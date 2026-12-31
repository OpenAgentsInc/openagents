/**
 * Zero-External-Dependency PostgreSQL v3 Wire Client (`#15086`).
 *
 * Pure `node:net` / `node:tls` / `node:crypto` implementation supporting:
 *   - `AuthenticationOk`, Cleartext, MD5, and `SCRAM-SHA-256` SASL authentication
 *   - Extended Query Protocol (`Parse` / `Bind` / `Describe` / `Execute` / `Sync`) for `$1, $2` bindings
 *   - `SimpleQuery` (`'Q'`) for multi-statement DDL & lightweight pings
 *   - `pgvector` (`CREATE EXTENSION IF NOT EXISTS vector`, `[0.1,0.2,...]` + `<=>` cosine distance)
 *   - Column OID decoding & canonical ISO-8601 UTC timestamp normalization
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto"
import * as fs from "node:fs"
import * as net from "node:net"
import * as path from "node:path"
import * as tls from "node:tls"
import { Effect, Schema } from "effect"

export class PgWireError extends Schema.TaggedError<PgWireError>()(
  "PgWireError",
  {
    code: Schema.Literals([
      "connect_failed",
      "auth_failed",
      "query_error",
      "protocol_error",
      "connection_lost",
      "timeout"
    ]),
    sqlState: Schema.optional(Schema.String),
    detail: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface PgConnectionOptions {
  readonly url?: string | undefined
  readonly host?: string | undefined
  readonly socketPath?: string | undefined
  readonly port?: number | undefined
  readonly user?: string | undefined
  readonly password?: string | undefined
  readonly database?: string | undefined
  readonly ssl?: boolean | { readonly rejectUnauthorized?: boolean | undefined } | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly queryTimeoutMs?: number | undefined
}

export interface PgQueryResult<Row = Record<string, unknown>> {
  readonly rows: ReadonlyArray<Row>
  readonly rowCount: number
  readonly command: string
  readonly fields: ReadonlyArray<{ readonly name: string; readonly dataTypeOid: number }>
}

export interface PgNotification {
  readonly backendPid: number
  readonly channel: string
  readonly payload: string
}

export function parsePgNotificationBody(body: Buffer): PgNotification {
  const backendPid = body.length >= 4 ? body.readInt32BE(0) : 0
  const chEnd = body.indexOf(0, 4)
  const channel = chEnd === -1 ? "" : body.subarray(4, chEnd).toString("utf8")
  const payloadStart = chEnd === -1 ? body.length : chEnd + 1
  const payloadEnd = body.indexOf(0, payloadStart)
  const payload =
    payloadStart >= body.length
      ? ""
      : body
          .subarray(payloadStart, payloadEnd === -1 ? body.length : payloadEnd)
          .toString("utf8")
  return { backendPid, channel, payload }
}

interface BackendMessage {
  readonly type: number
  readonly body: Buffer
}

// PostgreSQL Built-in Type OIDs
const OID_BOOL = 16
const OID_BYTEA = 17
const OID_INT8 = 20
const OID_INT2 = 21
const OID_INT4 = 23
const OID_FLOAT4 = 700
const OID_FLOAT8 = 701
const OID_TIMESTAMP = 1114
const OID_TIMESTAMPTZ = 1184
const OID_NUMERIC = 1700

function md5Hex(input: string | Buffer): string {
  return createHash("md5").update(input).digest("hex")
}

function sha256Buf(input: string | Buffer): Buffer {
  return createHash("sha256").update(input).digest()
}

function hmacSha256Buf(key: Buffer | string, data: string | Buffer): Buffer {
  return createHmac("sha256", key).update(data).digest()
}

function xorBuffers(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.allocUnsafe(a.length)
  for (let i = 0; i < a.length; i++) {
    out[i] = (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  return out
}

function buildFrontendMessage(typeChar: string, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(1 + 4 + payload.length)
  out[0] = typeChar.charCodeAt(0)
  out.writeInt32BE(4 + payload.length, 1)
  payload.copy(out, 5)
  return out
}

function cstr(value: string): Buffer {
  return Buffer.from(`${value}\0`, "utf8")
}

function parsePgErrorFields(body: Buffer): {
  readonly severity: string
  readonly sqlState: string
  readonly message: string
  readonly detail: string | undefined
} {
  let offset = 0
  let severity = "ERROR"
  let sqlState = "XX000"
  let message = "PostgreSQL error"
  let detail: string | undefined

  while (offset < body.length) {
    const fieldType = body[offset]
    offset += 1
    if (fieldType === 0 || fieldType === undefined) break
    const nulIdx = body.indexOf(0, offset)
    const end = nulIdx === -1 ? body.length : nulIdx
    const val = body.subarray(offset, end).toString("utf8")
    offset = end + 1
    if (fieldType === 0x53) severity = val // 'S'
    else if (fieldType === 0x43) sqlState = val // 'C'
    else if (fieldType === 0x4d) message = val // 'M'
    else if (fieldType === 0x44) detail = val // 'D'
  }

  return { severity, sqlState, message, detail }
}

function normalizePgTimestampToIsoUtc(raw: string, isTz: boolean): string {
  const trimmed = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    return trimmed
  }
  let isoCandidate = trimmed.replace(" ", "T")
  if (!isTz && !/[Z+-]\d*$/.test(isoCandidate)) {
    isoCandidate += "Z"
  } else if (/[+-]\d{2}$/.test(isoCandidate)) {
    isoCandidate += ":00"
  }
  const parsed = new Date(isoCandidate)
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString()
}

function decodePgTextColumn(raw: string, oid: number): unknown {
  switch (oid) {
    case OID_BOOL:
      return raw === "t" || raw === "true" || raw === "1"
    case OID_INT2:
    case OID_INT4:
      return Number(raw)
    case OID_INT8: {
      const n = Number(raw)
      return Number.isSafeInteger(n) ? n : raw
    }
    case OID_FLOAT4:
    case OID_FLOAT8:
    case OID_NUMERIC:
      return Number(raw)
    case OID_BYTEA: {
      if (raw.startsWith("\\x")) {
        return new Uint8Array(Buffer.from(raw.slice(2), "hex"))
      }
      return new TextEncoder().encode(raw)
    }
    case OID_TIMESTAMP:
      return normalizePgTimestampToIsoUtc(raw, false)
    case OID_TIMESTAMPTZ:
      return normalizePgTimestampToIsoUtc(raw, true)
    default:
      return raw
  }
}

export function serializePgParameter(param: unknown): {
  readonly oid: number
  readonly text: string | null
} {
  if (param === null || param === undefined) {
    return { oid: 0, text: null }
  }
  if (typeof param === "boolean") {
    return { oid: OID_BOOL, text: param ? "t" : "f" }
  }
  if (typeof param === "number") {
    if (!Number.isFinite(param)) {
      throw new RangeError(`Non-finite SQL number parameter: ${String(param)}`)
    }
    return { oid: 0, text: String(param) }
  }
  if (typeof param === "bigint") {
    return { oid: OID_INT8, text: param.toString(10) }
  }
  if (param instanceof Date) {
    return { oid: 0, text: param.toISOString() }
  }
  if (param instanceof Float32Array) {
    return { oid: 0, text: `[${Array.from(param).join(",")}]` }
  }
  if (param instanceof Uint8Array) {
    const hex = Buffer.from(param.buffer, param.byteOffset, param.byteLength).toString("hex")
    return { oid: OID_BYTEA, text: `\\x${hex}` }
  }
  if (typeof param === "string") {
    return { oid: 0, text: param }
  }
  return { oid: 0, text: JSON.stringify(param) }
}

function parseCommandRowCount(tag: string): number {
  const parts = tag.trim().split(/\s+/)
  if (parts.length === 0) return 0
  const last = parts[parts.length - 1]
  if (last !== undefined && /^[0-9]+$/.test(last)) {
    return Number(last)
  }
  return 0
}

function resolveUnixSocketPath(rawHostOrPath: string, port: number): string {
  const trimmed = rawHostOrPath.trim()
  try {
    const st = fs.statSync(trimmed)
    if (st.isDirectory()) {
      return path.join(trimmed, `.s.PGSQL.${port}`)
    }
    return trimmed
  } catch {
    if (trimmed.includes(".s.PGSQL.") || trimmed.endsWith(".sock")) {
      return trimmed
    }
    if (trimmed.startsWith("/cloudsql/") || trimmed.startsWith("/var/run/")) {
      return `${trimmed.replace(/\/+$/, "")}/.s.PGSQL.${port}`
    }
    return trimmed
  }
}

function parsePgConnectionUrl(rawUrl: string): {
  readonly parsed: URL
  readonly hadEmptyAuthorityHost: boolean
} {
  const emptyHostMatch = /^(postgres(?:ql)?):\/\/([^/?#]*)@\/(.*)$/i.exec(rawUrl.trim())
  if (emptyHostMatch) {
    const scheme = emptyHostMatch[1]!
    const userInfo = emptyHostMatch[2]!
    const rest = emptyHostMatch[3]!
    return {
      parsed: new URL(`${scheme}://${userInfo}@localhost/${rest}`),
      hadEmptyAuthorityHost: true
    }
  }
  return {
    parsed: new URL(rawUrl.trim()),
    hadEmptyAuthorityHost: false
  }
}

export function normalizePgConfig(options: PgConnectionOptions): {
  readonly host: string
  readonly socketPath: string | undefined
  readonly port: number
  readonly user: string
  readonly password: string
  readonly database: string
  readonly ssl: false | { readonly rejectUnauthorized: boolean }
  readonly connectTimeoutMs: number
  readonly queryTimeoutMs: number
} {
  let host = options.host ?? "127.0.0.1"
  let explicitSocketPath = options.socketPath
  let port = options.port ?? 5432
  let user = options.user ?? "postgres"
  let password = options.password ?? ""
  let database = options.database ?? "postgres"
  let ssl: false | { readonly rejectUnauthorized: boolean } =
    options.ssl === true
      ? { rejectUnauthorized: true }
      : typeof options.ssl === "object" && options.ssl !== null
        ? { rejectUnauthorized: options.ssl.rejectUnauthorized ?? true }
        : false

  if (options.url) {
    const { parsed, hadEmptyAuthorityHost } = parsePgConnectionUrl(options.url)
    if (!hadEmptyAuthorityHost && parsed.hostname) {
      host = decodeURIComponent(parsed.hostname)
    }
    if (parsed.port) port = Number(parsed.port)
    if (parsed.username) user = decodeURIComponent(parsed.username)
    if (parsed.password && options.password === undefined) {
      password = decodeURIComponent(parsed.password)
    }
    const dbPath = parsed.pathname.replace(/^\/+/, "")
    if (dbPath.length > 0) database = decodeURIComponent(dbPath)
    const queryHost = parsed.searchParams.get("host") ?? parsed.searchParams.get("socket")
    if (queryHost && queryHost.trim().length > 0 && options.host === undefined) {
      host = queryHost.trim()
    }
    const queryPort = parsed.searchParams.get("port")
    if (queryPort && /^[0-9]+$/.test(queryPort) && options.port === undefined) {
      port = Number(queryPort)
    }
    const queryUser = parsed.searchParams.get("user")
    if (queryUser && !parsed.username && options.user === undefined) {
      user = queryUser
    }
    const sslMode = parsed.searchParams.get("sslmode")
    if (sslMode === "disable") {
      ssl = false
    } else if (sslMode === "require" || sslMode === "verify-full") {
      ssl = { rejectUnauthorized: sslMode === "verify-full" }
    } else if (sslMode === "no-verify") {
      ssl = { rejectUnauthorized: false }
    }
  }

  const socketPath =
    explicitSocketPath && explicitSocketPath.trim().length > 0
      ? resolveUnixSocketPath(explicitSocketPath, port)
      : host.startsWith("/")
        ? resolveUnixSocketPath(host, port)
        : undefined

  return {
    host,
    socketPath,
    port,
    user,
    password,
    database,
    ssl: socketPath && options.ssl === undefined ? false : ssl,
    connectTimeoutMs: options.connectTimeoutMs ?? 8_000,
    queryTimeoutMs: options.queryTimeoutMs ?? 30_000
  }
}

class SocketPacketStream {
  private socket: net.Socket
  private buffer: Buffer = Buffer.alloc(0)
  private closedError: Error | null = null
  private waiter: (() => void) | null = null
  private asyncNotificationHandler: ((n: PgNotification) => void) | null = null

  constructor(socket: net.Socket) {
    this.socket = socket
    this.attachListeners(socket)
  }

  setAsyncNotificationHandler(handler: ((n: PgNotification) => void) | null): void {
    this.asyncNotificationHandler = handler
    if (handler && this.waiter === null) {
      this.drainIdleNotifications()
    }
  }

  private drainIdleNotifications(): void {
    if (!this.asyncNotificationHandler || this.waiter !== null) return
    while (this.waiter === null && this.buffer.length >= 5) {
      if (this.buffer[0] !== 0x41) break // 'A' NotificationResponse
      const totalLen = this.buffer.readInt32BE(1)
      if (totalLen < 4 || this.buffer.length < 1 + totalLen) break
      const body = this.buffer.subarray(5, 1 + totalLen)
      this.buffer = this.buffer.subarray(1 + totalLen)
      try {
        this.asyncNotificationHandler(parsePgNotificationBody(body))
      } catch {
        // Isolate notification callback errors from socket framing
      }
    }
  }

  private attachListeners(sock: net.Socket): void {
    sock.on("data", (chunk: Buffer) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      } else {
        this.drainIdleNotifications()
      }
    })
    sock.on("error", (err) => {
      this.closedError = err
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      }
    })
    sock.on("close", () => {
      if (!this.closedError) {
        this.closedError = new Error("PostgreSQL socket closed by peer.")
      }
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      }
    })
  }

  upgradeSocket(tlsSocket: tls.TLSSocket): void {
    this.socket.removeAllListeners("data")
    this.socket.removeAllListeners("error")
    this.socket.removeAllListeners("close")
    this.socket = tlsSocket
    this.attachListeners(tlsSocket)
  }

  get rawSocket(): net.Socket {
    return this.socket
  }

  get isClosed(): boolean {
    return this.closedError !== null || this.socket.destroyed
  }

  write(data: Buffer): Promise<void> {
    if (this.closedError || this.socket.destroyed) {
      return Promise.reject(
        new PgWireError({
          code: "connection_lost",
          message: this.closedError?.message ?? "PostgreSQL socket is closed."
        })
      )
    }
    return new Promise<void>((resolve, reject) => {
      this.socket.write(data, (err) => {
        if (err) {
          this.closedError = err
          reject(
            new PgWireError({
              code: "connection_lost",
              message: `PostgreSQL socket write error: ${err.message}`,
              cause: err
            })
          )
        } else {
          resolve()
        }
      })
    })
  }

  async readExact(byteCount: number, timeoutMs: number): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs
    while (this.buffer.length < byteCount) {
      if (this.closedError) {
        throw new PgWireError({
          code: "connection_lost",
          message: this.closedError.message,
          cause: this.closedError
        })
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        this.socket.destroy()
        throw new PgWireError({
          code: "timeout",
          message: `PostgreSQL read timed out after ${timeoutMs}ms`
        })
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.waiter === onWake) this.waiter = null
          resolve()
        }, remaining)
        const onWake = () => {
          clearTimeout(timer)
          resolve()
        }
        this.waiter = onWake
      })
    }
    const out = this.buffer.subarray(0, byteCount)
    this.buffer = this.buffer.subarray(byteCount)
    return out
  }

  async readBackendMessage(timeoutMs: number): Promise<BackendMessage> {
    const header = await this.readExact(5, timeoutMs)
    const type = header[0]!
    const totalLen = header.readInt32BE(1)
    if (totalLen < 4) {
      throw new PgWireError({
        code: "protocol_error",
        message: `Invalid PostgreSQL backend message length ${totalLen}`
      })
    }
    const body = totalLen > 4 ? await this.readExact(totalLen - 4, timeoutMs) : Buffer.alloc(0)
    return { type, body }
  }
}

const FATAL_CONNECTION_SQLSTATES = new Set([
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006" // connection_failure
])

export class PgWireClient {
  private readonly stream: SocketPacketStream
  private readonly queryTimeoutMs: number
  private mutex: Promise<void> = Promise.resolve()
  private pid = 0
  private secretKey = 0
  private txStatus: string = "I"
  private closed = false

  private constructor(stream: SocketPacketStream, queryTimeoutMs: number) {
    this.stream = stream
    this.queryTimeoutMs = queryTimeoutMs
  }

  get backendPid(): number {
    return this.pid
  }

  get transactionStatus(): string {
    return this.txStatus
  }

  get isHealthy(): boolean {
    return !this.closed && !this.stream.isClosed && this.txStatus !== "E"
  }

  static async connectPromise(options: PgConnectionOptions = {}): Promise<PgWireClient> {
    const cfg = normalizePgConfig(options)
    const targetLabel = cfg.socketPath ?? `${cfg.host}:${cfg.port}`
    const rawSocket = await new Promise<net.Socket>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          sock.destroy()
          reject(
            new PgWireError({
              code: "timeout",
              message: `PostgreSQL connect timed out after ${cfg.connectTimeoutMs}ms (${targetLabel})`
            })
          )
        }
      }, cfg.connectTimeoutMs)

      const onConnected = () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(sock)
        }
      }

      const sock = cfg.socketPath
        ? net.connect({ path: cfg.socketPath }, onConnected)
        : net.createConnection({ host: cfg.host, port: cfg.port }, onConnected)
      if (!cfg.socketPath) {
        sock.setNoDelay(true)
      }
      sock.once("error", (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(
            new PgWireError({
              code: "connect_failed",
              message: `PostgreSQL connect failed (${targetLabel}): ${err.message}`,
              cause: err
            })
          )
        }
      })
    })

    const stream = new SocketPacketStream(rawSocket)

    try {
      if (cfg.ssl) {
        const sslReq = Buffer.allocUnsafe(8)
        sslReq.writeInt32BE(8, 0)
        sslReq.writeInt32BE(80877103, 4)
        await stream.write(sslReq)
        const sslReply = await stream.readExact(1, cfg.connectTimeoutMs)
        if (sslReply[0] === 0x53) {
          const tlsSock = await new Promise<tls.TLSSocket>((resolve, reject) => {
            const upgraded = tls.connect(
              {
                socket: rawSocket,
                servername: cfg.host,
                rejectUnauthorized: cfg.ssl !== false ? cfg.ssl.rejectUnauthorized : true
              },
              () => resolve(upgraded)
            )
            upgraded.once("error", reject)
          })
          stream.upgradeSocket(tlsSock)
        } else {
          throw new PgWireError({
            code: "connect_failed",
            message: "PostgreSQL server rejected SSL negotiation."
          })
        }
      }

      // StartupMessage (v3.0 = 196608)
      const paramsBuf = Buffer.concat([
        cstr("user"),
        cstr(cfg.user),
        cstr("database"),
        cstr(cfg.database),
        cstr("client_encoding"),
        cstr("UTF8"),
        cstr("TimeZone"),
        cstr("UTC"),
        Buffer.from([0])
      ])
      const startup = Buffer.allocUnsafe(8 + paramsBuf.length)
      startup.writeInt32BE(8 + paramsBuf.length, 0)
      startup.writeInt32BE(196608, 4)
      paramsBuf.copy(startup, 8)
      await stream.write(startup)

      const client = new PgWireClient(stream, cfg.queryTimeoutMs)
      await client.performAuthHandshake(cfg.user, cfg.password, cfg.connectTimeoutMs)
      return client
    } catch (err) {
      rawSocket.destroy()
      throw err instanceof PgWireError
        ? err
        : new PgWireError({
            code: "connect_failed",
            message: `PostgreSQL handshake failed: ${String(err)}`,
            cause: err
          })
    }
  }

  static connect(
    options: PgConnectionOptions = {}
  ): Effect.Effect<PgWireClient, PgWireError> {
    return Effect.tryPromise({
      try: () => PgWireClient.connectPromise(options),
      catch: (cause) =>
        cause instanceof PgWireError
          ? cause
          : new PgWireError({
              code: "connect_failed",
              message: String(cause),
              cause
            })
    })
  }

  private async performAuthHandshake(
    user: string,
    password: string,
    timeoutMs: number
  ): Promise<void> {
    let scramState:
      | {
          readonly clientNonce: string
          readonly clientFirstBare: string
        }
      | undefined
    let expectedServerSigB64: string | undefined

    while (true) {
      const msg = await this.stream.readBackendMessage(timeoutMs)

      // 'E' ErrorResponse
      if (msg.type === 0x45) {
        const parsed = parsePgErrorFields(msg.body)
        throw new PgWireError({
          code: "auth_failed",
          sqlState: parsed.sqlState,
          ...(parsed.detail !== undefined ? { detail: parsed.detail } : {}),
          message: `${parsed.severity} (${parsed.sqlState}): ${parsed.message}`
        })
      }

      // 'R' Authentication*
      if (msg.type === 0x52) {
        const authType = msg.body.readInt32BE(0)
        if (authType === 0) {
          // AuthenticationOk — keep reading until 'Z' ReadyForQuery
          continue
        }
        if (authType === 3) {
          // AuthenticationCleartextPassword
          await this.stream.write(buildFrontendMessage("p", cstr(password)))
          continue
        }
        if (authType === 5) {
          // AuthenticationMD5Password
          const salt = msg.body.subarray(4, 8)
          const inner = md5Hex(`${password}${user}`)
          const outer = md5Hex(Buffer.concat([Buffer.from(inner, "utf8"), salt]))
          await this.stream.write(buildFrontendMessage("p", cstr(`md5${outer}`)))
          continue
        }
        if (authType === 10) {
          // AuthenticationSASL (SCRAM-SHA-256)
          const mechanisms: Array<string> = []
          let cursor = 4
          while (cursor < msg.body.length) {
            const nul = msg.body.indexOf(0, cursor)
            if (nul === -1 || nul === cursor) break
            mechanisms.push(msg.body.subarray(cursor, nul).toString("utf8"))
            cursor = nul + 1
          }
          if (!mechanisms.includes("SCRAM-SHA-256")) {
            throw new PgWireError({
              code: "auth_failed",
              message: `Unsupported PostgreSQL SASL mechanisms: ${mechanisms.join(", ")}`
            })
          }
          const clientNonce = randomBytes(18).toString("base64")
          const clientFirstBare = `n=,r=${clientNonce}`
          const clientFirstMsg = Buffer.from(`n,,${clientFirstBare}`, "utf8")
          const mechBuf = cstr("SCRAM-SHA-256")
          const payload = Buffer.allocUnsafe(mechBuf.length + 4 + clientFirstMsg.length)
          mechBuf.copy(payload, 0)
          payload.writeInt32BE(clientFirstMsg.length, mechBuf.length)
          clientFirstMsg.copy(payload, mechBuf.length + 4)
          scramState = { clientNonce, clientFirstBare }
          await this.stream.write(buildFrontendMessage("p", payload))
          continue
        }
        if (authType === 11) {
          // AuthenticationSASLContinue
          if (!scramState) {
            throw new PgWireError({
              code: "auth_failed",
              message: "Unexpected AuthenticationSASLContinue before SASLInitialResponse."
            })
          }
          const serverFirst = msg.body.subarray(4).toString("utf8")
          const attrs = new Map<string, string>()
          for (const part of serverFirst.split(",")) {
            const eq = part.indexOf("=")
            if (eq > 0) attrs.set(part.slice(0, eq), part.slice(eq + 1))
          }
          const combinedNonce = attrs.get("r") ?? ""
          const saltB64 = attrs.get("s") ?? ""
          const iterRaw = Number(attrs.get("i") ?? "0")
          if (!combinedNonce.startsWith(scramState.clientNonce) || !saltB64 || iterRaw < 1) {
            throw new PgWireError({
              code: "auth_failed",
              message: "Malformed SCRAM-SHA-256 server-first-message."
            })
          }
          const salt = Buffer.from(saltB64, "base64")
          const saltedPassword = pbkdf2Sync(
            Buffer.from(password, "utf8"),
            salt,
            iterRaw,
            32,
            "sha256"
          )
          const clientKey = hmacSha256Buf(saltedPassword, "Client Key")
          const storedKey = sha256Buf(clientKey)
          const serverKey = hmacSha256Buf(saltedPassword, "Server Key")
          const clientFinalWithoutProof = `c=biws,r=${combinedNonce}`
          const authMessage = `${scramState.clientFirstBare},${serverFirst},${clientFinalWithoutProof}`
          const clientSignature = hmacSha256Buf(storedKey, authMessage)
          const clientProof = xorBuffers(clientKey, clientSignature).toString("base64")
          expectedServerSigB64 = hmacSha256Buf(serverKey, authMessage).toString("base64")
          const clientFinal = Buffer.from(`${clientFinalWithoutProof},p=${clientProof}`, "utf8")
          await this.stream.write(buildFrontendMessage("p", clientFinal))
          continue
        }
        if (authType === 12) {
          // AuthenticationSASLFinal
          const serverFinal = msg.body.subarray(4).toString("utf8")
          const verifier = serverFinal.startsWith("v=") ? serverFinal.slice(2).trim() : ""
          if (
            !expectedServerSigB64 ||
            verifier.length !== expectedServerSigB64.length ||
            !timingSafeEqual(Buffer.from(verifier), Buffer.from(expectedServerSigB64))
          ) {
            throw new PgWireError({
              code: "auth_failed",
              message: "SCRAM-SHA-256 server signature verification failed."
            })
          }
          continue
        }
        throw new PgWireError({
          code: "auth_failed",
          message: `Unsupported PostgreSQL auth code ${authType}`
        })
      }

      // 'K' BackendKeyData
      if (msg.type === 0x4b && msg.body.length >= 8) {
        this.pid = msg.body.readInt32BE(0)
        this.secretKey = msg.body.readInt32BE(4)
        void this.secretKey
        continue
      }

      // 'S' ParameterStatus / 'N' NoticeResponse
      if (msg.type === 0x53 || msg.type === 0x4e) {
        continue
      }

      // 'Z' ReadyForQuery
      if (msg.type === 0x5a) {
        this.txStatus = String.fromCharCode(msg.body[0] ?? 0x49)
        return
      }
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutex.then(fn, fn)
    this.mutex = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  querySimplePromise<Row = Record<string, unknown>>(sql: string): Promise<PgQueryResult<Row>> {
    return this.enqueue(async () => {
      await this.stream.write(buildFrontendMessage("Q", cstr(sql)))
      return this.collectQueryMessages<Row>()
    })
  }

  queryExtendedPromise<Row = Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>
  ): Promise<PgQueryResult<Row>> {
    return this.enqueue(async () => {
      const serialized = params.map(serializePgParameter)

      // 1. Parse ('P'): unnamed statement "" + sql + paramOids
      const stmtName = Buffer.from([0])
      const sqlBuf = cstr(sql)
      const oidsBuf = Buffer.allocUnsafe(2 + serialized.length * 4)
      oidsBuf.writeInt16BE(serialized.length, 0)
      for (let i = 0; i < serialized.length; i++) {
        oidsBuf.writeInt32BE(serialized[i]!.oid, 2 + i * 4)
      }
      const parseMsg = buildFrontendMessage("P", Buffer.concat([stmtName, sqlBuf, oidsBuf]))

      // 2. Bind ('B'): portal "" + stmt "" + 1 format code (0=text) + N params + 1 result format (0=text)
      const bindParts: Array<Buffer> = [
        Buffer.from([0]), // portal ""
        Buffer.from([0]), // statement ""
        Buffer.from([0, 1, 0, 0]) // 1 param format code = 0 (text)
      ]
      const countBuf = Buffer.allocUnsafe(2)
      countBuf.writeInt16BE(serialized.length, 0)
      bindParts.push(countBuf)

      for (const p of serialized) {
        if (p.text === null) {
          const nullLen = Buffer.allocUnsafe(4)
          nullLen.writeInt32BE(-1, 0)
          bindParts.push(nullLen)
        } else {
          const valBytes = Buffer.from(p.text, "utf8")
          const lenBuf = Buffer.allocUnsafe(4)
          lenBuf.writeInt32BE(valBytes.length, 0)
          bindParts.push(lenBuf, valBytes)
        }
      }
      bindParts.push(Buffer.from([0, 1, 0, 0])) // 1 result format code = 0 (text)
      const bindMsg = buildFrontendMessage("B", Buffer.concat(bindParts))

      // 3. Describe ('D'): 'P' portal ""
      const describeMsg = buildFrontendMessage("D", Buffer.from([0x50, 0x00]))

      // 4. Execute ('E'): portal "" + maxRows 0
      const executeMsg = buildFrontendMessage("E", Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]))

      // 5. Sync ('S')
      const syncMsg = buildFrontendMessage("S", Buffer.alloc(0))

      await this.stream.write(
        Buffer.concat([parseMsg, bindMsg, describeMsg, executeMsg, syncMsg])
      )
      return this.collectQueryMessages<Row>()
    })
  }

  private async collectQueryMessages<Row>(): Promise<PgQueryResult<Row>> {
    let fields: Array<{ readonly name: string; readonly dataTypeOid: number }> = []
    const rows: Array<Row> = []
    let rowCount = 0
    let command = ""
    let capturedError: PgWireError | null = null

    while (true) {
      const msg = await this.stream.readBackendMessage(this.queryTimeoutMs)

      // 'A' NotificationResponse (async LISTEN/NOTIFY frame arriving mid-query)
      if (msg.type === 0x41) {
        this.emitNotification(parsePgNotificationBody(msg.body))
        continue
      }

      // '1' ParseComplete, '2' BindComplete, 'n' NoData, 'I' EmptyQueryResponse, 'N' Notice, 'S' ParamStatus
      if (
        msg.type === 0x31 ||
        msg.type === 0x32 ||
        msg.type === 0x6e ||
        msg.type === 0x49 ||
        msg.type === 0x4e ||
        msg.type === 0x53
      ) {
        continue
      }

      // 'T' RowDescription
      if (msg.type === 0x54) {
        const fieldCount = msg.body.readInt16BE(0)
        let offset = 2
        fields = []
        for (let i = 0; i < fieldCount; i++) {
          const nul = msg.body.indexOf(0, offset)
          const name = msg.body.subarray(offset, nul).toString("utf8")
          offset = nul + 1
          // tableOid(4) + attrNum(2) + dataTypeOid(4) + dataTypeSize(2) + typeMod(4) + formatCode(2) = 18 bytes
          const dataTypeOid = msg.body.readInt32BE(offset + 6)
          offset += 18
          fields.push({ name, dataTypeOid })
        }
        continue
      }

      // 'D' DataRow
      if (msg.type === 0x44) {
        const colCount = msg.body.readInt16BE(0)
        let offset = 2
        const record: Record<string, unknown> = {}
        for (let i = 0; i < colCount; i++) {
          const len = msg.body.readInt32BE(offset)
          offset += 4
          const field = fields[i]
          const colName = field?.name ?? `col_${i}`
          if (len === -1) {
            record[colName] = null
          } else {
            const rawText = msg.body.subarray(offset, offset + len).toString("utf8")
            offset += len
            record[colName] = decodePgTextColumn(rawText, field?.dataTypeOid ?? 0)
          }
        }
        rows.push(record as Row)
        continue
      }

      // 'C' CommandComplete
      if (msg.type === 0x43) {
        const nul = msg.body.indexOf(0)
        const tag = msg.body.subarray(0, nul === -1 ? msg.body.length : nul).toString("utf8")
        command = tag
        const parsedCount = parseCommandRowCount(tag)
        rowCount = rows.length > 0 ? rows.length : parsedCount
        continue
      }

      // 'E' ErrorResponse
      if (msg.type === 0x45) {
        const parsed = parsePgErrorFields(msg.body)
        const isLost = FATAL_CONNECTION_SQLSTATES.has(parsed.sqlState)
        if (isLost) {
          this.closed = true
        }
        capturedError = new PgWireError({
          code: isLost ? "connection_lost" : "query_error",
          sqlState: parsed.sqlState,
          ...(parsed.detail !== undefined ? { detail: parsed.detail } : {}),
          message: `${parsed.severity} (${parsed.sqlState}): ${parsed.message}`
        })
        if (isLost) {
          this.stream.rawSocket.destroy()
          throw capturedError
        }
        continue
      }

      // 'Z' ReadyForQuery
      if (msg.type === 0x5a) {
        this.txStatus = String.fromCharCode(msg.body[0] ?? 0x49)
        if (capturedError) {
          throw capturedError
        }
        return {
          rows,
          rowCount,
          command,
          fields
        }
      }
    }
  }

  query<Row = Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<unknown> | undefined
  ): Effect.Effect<PgQueryResult<Row>, PgWireError> {
    return Effect.tryPromise({
      try: () =>
        params && params.length > 0
          ? this.queryExtendedPromise<Row>(sql, params)
          : this.querySimplePromise<Row>(sql),
      catch: (cause) =>
        cause instanceof PgWireError
          ? cause
          : new PgWireError({
              code: "query_error",
              message: String(cause),
              cause
            })
    })
  }

  private readonly notificationListeners = new Set<(n: PgNotification) => void>()

  private emitNotification(n: PgNotification): void {
    for (const cb of [...this.notificationListeners]) {
      try {
        cb(n)
      } catch {
        // Isolate notification listener failures
      }
    }
  }

  onNotification(listener: (n: PgNotification) => void): () => void {
    this.notificationListeners.add(listener)
    this.stream.setAsyncNotificationHandler((n) => this.emitNotification(n))
    return () => {
      this.notificationListeners.delete(listener)
      if (this.notificationListeners.size === 0) {
        this.stream.setAsyncNotificationHandler(null)
      }
    }
  }

  listen(channel: string): Effect.Effect<void, PgWireError> {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(channel)) {
      return Effect.fail(
        new PgWireError({
          code: "query_error",
          message: `Invalid PostgreSQL LISTEN channel identifier "${channel}".`
        })
      )
    }
    return Effect.asVoid(this.querySimple(`LISTEN "${channel}"`))
  }

  unlisten(channel: string): Effect.Effect<void, PgWireError> {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(channel)) {
      return Effect.fail(
        new PgWireError({
          code: "query_error",
          message: `Invalid PostgreSQL UNLISTEN channel identifier "${channel}".`
        })
      )
    }
    return Effect.asVoid(this.querySimple(`UNLISTEN "${channel}"`))
  }

  notify(channel: string, payload: string): Effect.Effect<void, PgWireError> {
    return Effect.asVoid(this.query("SELECT pg_notify($1, $2)", [channel, payload]))
  }

  ping(): Effect.Effect<void, PgWireError> {
    return Effect.asVoid(this.querySimple("SELECT 1"))
  }

  querySimple<Row = Record<string, unknown>>(
    sql: string
  ): Effect.Effect<PgQueryResult<Row>, PgWireError> {
    return Effect.tryPromise({
      try: () => this.querySimplePromise<Row>(sql),
      catch: (cause) =>
        cause instanceof PgWireError
          ? cause
          : new PgWireError({
              code: "query_error",
              message: String(cause),
              cause
            })
    })
  }

  async closePromise(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      if (!this.stream.isClosed) {
        await this.stream.write(buildFrontendMessage("X", Buffer.alloc(0)))
      }
    } catch {
      // ignore socket write error on close
    }
    this.stream.rawSocket.destroy()
  }

  close(): Effect.Effect<void> {
    return Effect.promise(() => this.closePromise())
  }
}
