/**
 * Zero-External-Dependency MySQL 8.4 / MariaDB v10 Wire Client (`#15086`).
 *
 * Pure `node:net` / `node:tls` / `node:crypto` implementation supporting:
 *   - `mysql_native_password` and `caching_sha2_password` (fast-auth `0x03` + RSA OAEP `0x02` exchange over TCP)
 *   - `COM_PING` (`0x0e`), `COM_QUERY` (`0x03`) with strict typed parameter escaping
 *   - `COM_STMT_PREPARE` (`0x16`) + `COM_STMT_EXECUTE` (`0x17`) + `COM_STMT_CLOSE` (`0x19`) binary protocol
 *   - Text & binary resultset decoding with canonical ISO-8601 UTC timestamp normalization
 */
import { constants as cryptoConstants, createHash, publicEncrypt } from "node:crypto"
import * as net from "node:net"
import * as tls from "node:tls"
import { Effect, Schema } from "effect"

export class MySqlWireError extends Schema.TaggedError<MySqlWireError>()(
  "MySqlWireError",
  {
    code: Schema.Literals([
      "connect_failed",
      "auth_failed",
      "query_error",
      "protocol_error",
      "connection_lost",
      "timeout"
    ]),
    errno: Schema.optional(Schema.Number),
    sqlState: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface MySqlConnectionOptions {
  readonly url?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly user?: string | undefined
  readonly password?: string | undefined
  readonly database?: string | undefined
  readonly tls?: boolean | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly queryTimeoutMs?: number | undefined
}

export interface MySqlQueryResult<Row = Record<string, unknown>> {
  readonly rows: ReadonlyArray<Row>
  readonly affectedRows: number
  readonly insertId: number
  readonly fields: ReadonlyArray<{ readonly name: string; readonly columnType: number }>
}

// Capability flags (intentionally omitting CLIENT_DEPRECATE_EOF for unambiguous EOF packet framing)
const CLIENT_LONG_PASSWORD = 0x00000001
const CLIENT_FOUND_ROWS = 0x00000002
const CLIENT_LONG_FLAG = 0x00000004
const CLIENT_CONNECT_WITH_DB = 0x00000008
const CLIENT_PROTOCOL_41 = 0x00000200
const CLIENT_TRANSACTIONS = 0x00002000
const CLIENT_SECURE_CONNECTION = 0x00008000
const CLIENT_MULTI_STATEMENTS = 0x00010000
const CLIENT_MULTI_RESULTS = 0x00020000
const CLIENT_PLUGIN_AUTH = 0x00080000
const CLIENT_PLUGIN_AUTH_LENENC_CLIENT_DATA = 0x00200000

// MySQL Column Types
const MYSQL_TYPE_DECIMAL = 0x00
const MYSQL_TYPE_TINY = 0x01
const MYSQL_TYPE_SHORT = 0x02
const MYSQL_TYPE_LONG = 0x03
const MYSQL_TYPE_FLOAT = 0x04
const MYSQL_TYPE_DOUBLE = 0x05
const MYSQL_TYPE_NULL = 0x06
const MYSQL_TYPE_TIMESTAMP = 0x07
const MYSQL_TYPE_LONGLONG = 0x08
const MYSQL_TYPE_INT24 = 0x09
const MYSQL_TYPE_DATE = 0x0a
const MYSQL_TYPE_TIME = 0x0b
const MYSQL_TYPE_DATETIME = 0x0c
const MYSQL_TYPE_YEAR = 0x0d
const MYSQL_TYPE_JSON = 0xf5
const MYSQL_TYPE_NEWDECIMAL = 0xf6
const MYSQL_TYPE_BLOB = 0xfc
const MYSQL_TYPE_VAR_STRING = 0xfd

const COLUMN_FLAG_UNSIGNED = 0x0020
const COLUMN_FLAG_BINARY = 0x0080

interface MySqlPacket {
  readonly seq: number
  readonly body: Buffer
}

interface ColumnDef {
  readonly name: string
  readonly columnType: number
  readonly flags: number
  readonly charset: number
}

function xorBuf(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.allocUnsafe(a.length)
  for (let i = 0; i < a.length; i++) {
    out[i] = (a[i] ?? 0) ^ (b[i % b.length] ?? 0)
  }
  return out
}

function scrambleNativePassword(password: string, nonce: Buffer): Buffer {
  if (password.length === 0) return Buffer.alloc(0)
  const s1 = createHash("sha1").update(password, "utf8").digest()
  const s2 = createHash("sha1").update(s1).digest()
  const s3 = createHash("sha1")
    .update(Buffer.concat([nonce.subarray(0, 20), s2]))
    .digest()
  return xorBuf(s1, s3)
}

function scrambleCachingSha2Password(password: string, nonce: Buffer): Buffer {
  if (password.length === 0) return Buffer.alloc(0)
  const h1 = createHash("sha256").update(password, "utf8").digest()
  const h2 = createHash("sha256").update(h1).digest()
  const h3 = createHash("sha256")
    .update(Buffer.concat([h2, nonce.subarray(0, 20)]))
    .digest()
  return xorBuf(h1, h3)
}

function readLenEncInt(
  buf: Buffer,
  offset: number
): { readonly value: number | null; readonly next: number } {
  const first = buf[offset]
  if (first === undefined) return { value: 0, next: offset }
  if (first < 0xfb) {
    return { value: first, next: offset + 1 }
  }
  if (first === 0xfb) {
    return { value: null, next: offset + 1 }
  }
  if (first === 0xfc) {
    return { value: buf.readUInt16LE(offset + 1), next: offset + 3 }
  }
  if (first === 0xfd) {
    const val = buf[offset + 1]! | (buf[offset + 2]! << 8) | (buf[offset + 3]! << 16)
    return { value: val, next: offset + 4 }
  }
  const big = buf.readBigUInt64LE(offset + 1)
  return { value: Number(big), next: offset + 9 }
}

function writeLenEncInt(value: number): Buffer {
  if (value < 0xfb) {
    return Buffer.from([value])
  }
  if (value <= 0xffff) {
    const b = Buffer.allocUnsafe(3)
    b[0] = 0xfc
    b.writeUInt16LE(value, 1)
    return b
  }
  if (value <= 0xffffff) {
    const b = Buffer.allocUnsafe(4)
    b[0] = 0xfd
    b[1] = value & 0xff
    b[2] = (value >> 8) & 0xff
    b[3] = (value >> 16) & 0xff
    return b
  }
  const b = Buffer.allocUnsafe(9)
  b[0] = 0xfe
  b.writeBigUInt64LE(BigInt(value), 1)
  return b
}

function readLenEncBytes(
  buf: Buffer,
  offset: number
): { readonly bytes: Buffer | null; readonly next: number } {
  const lenInfo = readLenEncInt(buf, offset)
  if (lenInfo.value === null) {
    return { bytes: null, next: lenInfo.next }
  }
  const end = lenInfo.next + lenInfo.value
  return {
    bytes: buf.subarray(lenInfo.next, end),
    next: end
  }
}

function parseErrPacket(body: Buffer, code: MySqlWireError["code"] = "query_error"): MySqlWireError {
  const errno = body.length >= 3 ? body.readUInt16LE(1) : 0
  let sqlState: string | undefined
  let msgOffset = 3
  if (body[3] === 0x23 && body.length >= 9) {
    sqlState = body.subarray(4, 9).toString("ascii")
    msgOffset = 9
  }
  const msg = body.subarray(msgOffset).toString("utf8")
  const isLost = errno === 4031 || errno === 1053 || errno === 2006 || errno === 2013
  return new MySqlWireError({
    code: isLost ? "connection_lost" : code,
    errno,
    ...(sqlState !== undefined ? { sqlState } : {}),
    message: `MySQL error ${errno}${sqlState ? ` (${sqlState})` : ""}: ${msg}`
  })
}

function parseOkPacket(body: Buffer): {
  readonly affectedRows: number
  readonly insertId: number
  readonly statusFlags: number
} {
  const aff = readLenEncInt(body, 1)
  const ins = readLenEncInt(body, aff.next)
  const statusFlags = body.length >= ins.next + 2 ? body.readUInt16LE(ins.next) : 0
  return {
    affectedRows: aff.value ?? 0,
    insertId: ins.value ?? 0,
    statusFlags
  }
}

function isEofPacket(body: Buffer): boolean {
  return body[0] === 0xfe && body.length < 9
}

function parseColumnDefinition(body: Buffer): ColumnDef {
  let cursor = 0
  // catalog, schema, table, org_table, name, org_name
  for (let i = 0; i < 4; i++) {
    cursor = readLenEncBytes(body, cursor).next
  }
  const nameField = readLenEncBytes(body, cursor)
  const name = nameField.bytes ? nameField.bytes.toString("utf8") : ""
  cursor = nameField.next
  cursor = readLenEncBytes(body, cursor).next // org_name
  const fixedLen = readLenEncInt(body, cursor)
  cursor = fixedLen.next
  const charset = body.readUInt16LE(cursor)
  const columnType = body[cursor + 6] ?? MYSQL_TYPE_VAR_STRING
  const flags = body.readUInt16LE(cursor + 7)
  return { name, columnType, flags, charset }
}

function normalizeMySqlDateStringToIsoUtc(raw: string): string {
  const trimmed = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    return trimmed
  }
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(trimmed)
  if (m) {
    const parsed = new Date(`${m[1]}T${m[2]}Z`)
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString()
    }
  }
  return trimmed
}

function decodeMySqlTextValue(bytes: Buffer, col: ColumnDef): unknown {
  if (
    col.charset === 63 &&
    (col.flags & COLUMN_FLAG_BINARY) !== 0 &&
    col.columnType === MYSQL_TYPE_BLOB
  ) {
    return new Uint8Array(bytes)
  }
  const str = bytes.toString("utf8")
  switch (col.columnType) {
    case MYSQL_TYPE_TINY:
    case MYSQL_TYPE_SHORT:
    case MYSQL_TYPE_INT24:
    case MYSQL_TYPE_LONG:
    case MYSQL_TYPE_YEAR:
      return Number(str)
    case MYSQL_TYPE_LONGLONG: {
      const n = Number(str)
      return Number.isSafeInteger(n) ? n : str
    }
    case MYSQL_TYPE_FLOAT:
    case MYSQL_TYPE_DOUBLE:
    case MYSQL_TYPE_DECIMAL:
    case MYSQL_TYPE_NEWDECIMAL:
      return Number(str)
    case MYSQL_TYPE_TIMESTAMP:
    case MYSQL_TYPE_DATETIME:
      return normalizeMySqlDateStringToIsoUtc(str)
    case MYSQL_TYPE_JSON:
      return str
    default:
      return str
  }
}

export function escapeMySqlValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL"
  if (typeof value === "boolean") return value ? "1" : "0"
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Non-finite MySQL numeric parameter: ${String(value)}`)
    }
    return String(value)
  }
  if (typeof value === "bigint") {
    return value.toString(10)
  }
  if (value instanceof Date) {
    return escapeMySqlString(value.toISOString())
  }
  if (value instanceof Float32Array) {
    return escapeMySqlString(JSON.stringify(Array.from(value)))
  }
  if (value instanceof Uint8Array) {
    const hex = Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex")
    return `X'${hex}'`
  }
  if (typeof value === "string") {
    return escapeMySqlString(value)
  }
  return escapeMySqlString(JSON.stringify(value))
}

function escapeMySqlString(raw: string): string {
  let out = "'"
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    switch (ch) {
      case "\0":
        out += "\\0"
        break
      case "\b":
        out += "\\b"
        break
      case "\n":
        out += "\\n"
        break
      case "\r":
        out += "\\r"
        break
      case "\t":
        out += "\\t"
        break
      case "\x1a":
        out += "\\Z"
        break
      case "'":
        out += "\\'"
        break
      case "\\":
        out += "\\\\"
        break
      default:
        out += ch
        break
    }
  }
  out += "'"
  return out
}

export function interpolateMySqlParams(sql: string, params: ReadonlyArray<unknown>): string {
  if (params.length === 0) return sql
  let out = ""
  let paramIdx = 0
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]!
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      out += ch
      i += 1
      while (i < sql.length) {
        const c = sql[i]!
        out += c
        i += 1
        if (c === "\\" && quote === "'" && i < sql.length) {
          out += sql[i]!
          i += 1
          continue
        }
        if (c === quote) {
          if (i < sql.length && sql[i] === quote) {
            out += sql[i]!
            i += 1
            continue
          }
          break
        }
      }
      continue
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i)
      if (nl === -1) {
        out += sql.slice(i)
        break
      }
      out += sql.slice(i, nl + 1)
      i = nl + 1
      continue
    }
    if (ch === "?") {
      if (paramIdx >= params.length) {
        throw new MySqlWireError({
          code: "query_error",
          message: `Insufficient MySQL bind parameters: expected > ${paramIdx}, got ${params.length}`
        })
      }
      out += escapeMySqlValue(params[paramIdx])
      paramIdx += 1
      i += 1
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function normalizeMySqlConfig(options: MySqlConnectionOptions): {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  readonly database: string
  readonly useTls: boolean
  readonly connectTimeoutMs: number
  readonly queryTimeoutMs: number
} {
  let host = options.host ?? "127.0.0.1"
  let port = options.port ?? 3306
  let user = options.user ?? "root"
  let password = options.password ?? ""
  let database = options.database ?? ""
  let useTls = options.tls ?? false

  if (options.url) {
    const parsed = new URL(options.url)
    if (parsed.hostname) host = parsed.hostname
    if (parsed.port) port = Number(parsed.port)
    if (parsed.username) user = decodeURIComponent(parsed.username)
    if (parsed.password && options.password === undefined) {
      password = decodeURIComponent(parsed.password)
    }
    const dbName = parsed.pathname.replace(/^\/+/, "")
    if (dbName.length > 0) database = decodeURIComponent(dbName)
    if (parsed.protocol === "mysqls:" || parsed.searchParams.get("ssl") === "true") {
      useTls = true
    }
  }

  return {
    host,
    port,
    user,
    password,
    database,
    useTls,
    connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
    queryTimeoutMs: options.queryTimeoutMs ?? 30_000
  }
}

class MySqlPacketStream {
  readonly socket: net.Socket
  private buffer: Buffer = Buffer.alloc(0)
  private closedError: Error | null = null
  private waiter: (() => void) | null = null

  constructor(socket: net.Socket) {
    this.socket = socket
    socket.on("data", (chunk: Buffer) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      }
    })
    socket.on("error", (err) => {
      this.closedError = err
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      }
    })
    socket.on("close", () => {
      if (!this.closedError) {
        this.closedError = new Error("MySQL socket closed by peer.")
      }
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w()
      }
    })
  }

  get isClosed(): boolean {
    return this.closedError !== null || this.socket.destroyed
  }

  writePacket(seq: number, payload: Buffer): Promise<void> {
    if (this.closedError || this.socket.destroyed) {
      return Promise.reject(
        new MySqlWireError({
          code: "connection_lost",
          message: this.closedError?.message ?? "MySQL socket is closed."
        })
      )
    }
    const pkt = Buffer.allocUnsafe(4 + payload.length)
    pkt[0] = payload.length & 0xff
    pkt[1] = (payload.length >> 8) & 0xff
    pkt[2] = (payload.length >> 16) & 0xff
    pkt[3] = seq & 0xff
    payload.copy(pkt, 4)

    return new Promise<void>((resolve, reject) => {
      this.socket.write(pkt, (err) => {
        if (err) {
          this.closedError = err
          reject(
            new MySqlWireError({
              code: "connection_lost",
              message: `MySQL socket write failed: ${err.message}`,
              cause: err
            })
          )
        } else {
          resolve()
        }
      })
    })
  }

  private async readExact(count: number, timeoutMs: number): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs
    while (this.buffer.length < count) {
      if (this.closedError) {
        throw new MySqlWireError({
          code: "connection_lost",
          message: this.closedError.message,
          cause: this.closedError
        })
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        this.socket.destroy()
        throw new MySqlWireError({
          code: "timeout",
          message: `MySQL read timed out after ${timeoutMs}ms`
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
    const out = this.buffer.subarray(0, count)
    this.buffer = this.buffer.subarray(count)
    return out
  }

  async readPacket(timeoutMs: number): Promise<MySqlPacket> {
    const hdr = await this.readExact(4, timeoutMs)
    const len = hdr[0]! | (hdr[1]! << 8) | (hdr[2]! << 16)
    const seq = hdr[3]!
    const body = len > 0 ? await this.readExact(len, timeoutMs) : Buffer.alloc(0)
    return { seq, body }
  }
}

export class MySqlWireClient {
  private readonly stream: MySqlPacketStream
  private readonly queryTimeoutMs: number
  private mutex: Promise<void> = Promise.resolve()
  private connId = 0
  private closed = false

  private constructor(stream: MySqlPacketStream, connId: number, queryTimeoutMs: number) {
    this.stream = stream
    this.connId = connId
    this.queryTimeoutMs = queryTimeoutMs
  }

  get threadId(): number {
    return this.connId
  }

  get isHealthy(): boolean {
    return !this.closed && !this.stream.isClosed
  }

  static async connectPromise(options: MySqlConnectionOptions = {}): Promise<MySqlWireClient> {
    const cfg = normalizeMySqlConfig(options)
    const rawSocket = await new Promise<net.Socket>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          sock.destroy()
          reject(
            new MySqlWireError({
              code: "timeout",
              message: `MySQL connect timed out after ${cfg.connectTimeoutMs}ms (${cfg.host}:${cfg.port})`
            })
          )
        }
      }, cfg.connectTimeoutMs)

      const onConnect = () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(sock)
        }
      }

      const sock: net.Socket = cfg.useTls
        ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, onConnect)
        : net.createConnection({ host: cfg.host, port: cfg.port }, onConnect)

      sock.setNoDelay(true)
      sock.once("error", (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(
            new MySqlWireError({
              code: "connect_failed",
              message: `MySQL connect failed (${cfg.host}:${cfg.port}): ${err.message}`,
              cause: err
            })
          )
        }
      })
    })

    const stream = new MySqlPacketStream(rawSocket)
    try {
      const greeting = await stream.readPacket(cfg.connectTimeoutMs)
      if (greeting.body[0] === 0xff) {
        throw parseErrPacket(greeting.body, "connect_failed")
      }
      const protoVer = greeting.body[0]
      if (protoVer !== 0x0a) {
        throw new MySqlWireError({
          code: "protocol_error",
          message: `Unsupported MySQL handshake protocol version: ${String(protoVer)}`
        })
      }

      let cursor = 1
      const verNul = greeting.body.indexOf(0, cursor)
      cursor = verNul + 1
      const connId = greeting.body.readUInt32LE(cursor)
      cursor += 4
      const authPart1 = greeting.body.subarray(cursor, cursor + 8)
      cursor += 9 // 8 bytes + 1 filler
      cursor += 2 // capLower
      cursor += 1 // charset
      cursor += 2 // statusFlags
      cursor += 2 // capUpper
      const authDataLen = greeting.body[cursor] ?? 0
      cursor += 1
      cursor += 10 // reserved 10 zero bytes
      const part2Len = Math.max(13, authDataLen - 8)
      const rawPart2 = greeting.body.subarray(cursor, cursor + part2Len)
      const trimmedPart2 =
        rawPart2[rawPart2.length - 1] === 0
          ? rawPart2.subarray(0, rawPart2.length - 1)
          : rawPart2
      cursor += part2Len
      const pluginEnd = greeting.body.indexOf(0, cursor)
      let activePlugin = greeting.body
        .subarray(cursor, pluginEnd === -1 ? greeting.body.length : pluginEnd)
        .toString("utf8")
      if (!activePlugin) activePlugin = "caching_sha2_password"
      let activeNonce: Buffer = Buffer.from(Buffer.concat([authPart1, trimmedPart2]))

      const computeAuthData = (plugin: string, nonce: Buffer): Buffer =>
        plugin === "mysql_native_password"
          ? scrambleNativePassword(cfg.password, nonce)
          : scrambleCachingSha2Password(cfg.password, nonce)

      const authData = computeAuthData(activePlugin, activeNonce)
      const clientFlags =
        CLIENT_LONG_PASSWORD |
        CLIENT_FOUND_ROWS |
        CLIENT_LONG_FLAG |
        (cfg.database.length > 0 ? CLIENT_CONNECT_WITH_DB : 0) |
        CLIENT_PROTOCOL_41 |
        CLIENT_TRANSACTIONS |
        CLIENT_SECURE_CONNECTION |
        CLIENT_MULTI_STATEMENTS |
        CLIENT_MULTI_RESULTS |
        CLIENT_PLUGIN_AUTH |
        CLIENT_PLUGIN_AUTH_LENENC_CLIENT_DATA

      const fixedHeader = Buffer.alloc(32, 0)
      fixedHeader.writeUInt32LE(clientFlags >>> 0, 0)
      fixedHeader.writeUInt32LE(0x01000000, 4) // 16 MiB max packet
      fixedHeader[8] = 45 // utf8mb4_general_ci

      const respParts: Array<Buffer> = [
        fixedHeader,
        Buffer.from(`${cfg.user}\0`, "utf8"),
        writeLenEncInt(authData.length),
        authData
      ]
      if (cfg.database.length > 0) {
        respParts.push(Buffer.from(`${cfg.database}\0`, "utf8"))
      }
      respParts.push(Buffer.from(`${activePlugin}\0`, "utf8"))

      await stream.writePacket(greeting.seq + 1, Buffer.concat(respParts))

      // Auth state machine
      while (true) {
        const pkt = await stream.readPacket(cfg.connectTimeoutMs)
        const tag = pkt.body[0]

        if (tag === 0x00) {
          // OK_Packet
          break
        }

        if (tag === 0xff) {
          throw parseErrPacket(pkt.body, "auth_failed")
        }

        if (tag === 0xfe) {
          // AuthSwitchRequest
          const nul = pkt.body.indexOf(0, 1)
          activePlugin = pkt.body.subarray(1, nul).toString("utf8")
          const rawNonce = pkt.body.subarray(nul + 1)
          activeNonce = Buffer.from(
            rawNonce[rawNonce.length - 1] === 0
              ? rawNonce.subarray(0, rawNonce.length - 1)
              : rawNonce
          )
          const switchedData = computeAuthData(activePlugin, activeNonce)
          await stream.writePacket(pkt.seq + 1, switchedData)
          continue
        }

        if (tag === 0x01) {
          // AuthMoreData (caching_sha2_password)
          const subTag = pkt.body[1]
          if (subTag === 0x03) {
            // Fast-auth cache hit! Next packet will be OK_Packet (0x00).
            continue
          }
          if (subTag === 0x04) {
            // Perform full authentication
            if (cfg.useTls) {
              const plain = Buffer.concat([Buffer.from(cfg.password, "utf8"), Buffer.from([0])])
              await stream.writePacket(pkt.seq + 1, plain)
              continue
            }
            // Request server RSA public key (`0x02`)
            await stream.writePacket(pkt.seq + 1, Buffer.from([0x02]))
            const keyPkt = await stream.readPacket(cfg.connectTimeoutMs)
            if (keyPkt.body[0] === 0xff) {
              throw parseErrPacket(keyPkt.body, "auth_failed")
            }
            const pemKey = keyPkt.body.subarray(1).toString("utf8")
            const plain = Buffer.concat([Buffer.from(cfg.password, "utf8"), Buffer.from([0])])
            const xored = xorBuf(plain, activeNonce.subarray(0, 20))
            const encrypted = publicEncrypt(
              {
                key: pemKey,
                padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: "sha1"
              },
              xored
            )
            await stream.writePacket(keyPkt.seq + 1, encrypted)
            continue
          }
        }

        throw new MySqlWireError({
          code: "auth_failed",
          message: `Unexpected MySQL auth packet tag 0x${(tag ?? 0).toString(16)}`
        })
      }

      const client = new MySqlWireClient(stream, connId, cfg.queryTimeoutMs)
      await client.queryRawPromise(
        "SET SESSION time_zone = '+00:00', sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'STRICT_TRANS_TABLES,ANSI_QUOTES')"
      )
      return client
    } catch (err) {
      rawSocket.destroy()
      throw err instanceof MySqlWireError
        ? err
        : new MySqlWireError({
            code: "connect_failed",
            message: `MySQL handshake failed: ${String(err)}`,
            cause: err
          })
    }
  }

  static connect(
    options: MySqlConnectionOptions = {}
  ): Effect.Effect<MySqlWireClient, MySqlWireError> {
    return Effect.tryPromise({
      try: () => MySqlWireClient.connectPromise(options),
      catch: (cause) =>
        cause instanceof MySqlWireError
          ? cause
          : new MySqlWireError({
              code: "connect_failed",
              message: String(cause),
              cause
            })
    })
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutex.then(fn, fn)
    this.mutex = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  pingPromise(): Promise<void> {
    return this.enqueue(async () => {
      await this.stream.writePacket(0, Buffer.from([0x0e]))
      const pkt = await this.stream.readPacket(this.queryTimeoutMs)
      if (pkt.body[0] === 0xff) {
        throw parseErrPacket(pkt.body)
      }
    })
  }

  ping(): Effect.Effect<void, MySqlWireError> {
    return Effect.tryPromise({
      try: () => this.pingPromise(),
      catch: (cause) =>
        cause instanceof MySqlWireError
          ? cause
          : new MySqlWireError({
              code: "connection_lost",
              message: String(cause),
              cause
            })
    })
  }

  queryRawPromise<Row = Record<string, unknown>>(sql: string): Promise<MySqlQueryResult<Row>> {
    return this.enqueue(async () => {
      const cmdBuf = Buffer.concat([Buffer.from([0x03]), Buffer.from(sql, "utf8")])
      await this.stream.writePacket(0, cmdBuf)
      return this.readResultsets<Row>(false)
    })
  }

  private async readResultsets<Row>(binaryRows: boolean): Promise<MySqlQueryResult<Row>> {
    const SERVER_MORE_RESULTS_EXISTS = 0x0008
    let lastResult: MySqlQueryResult<Row> = {
      rows: [],
      affectedRows: 0,
      insertId: 0,
      fields: []
    }

    while (true) {
      const first = await this.stream.readPacket(this.queryTimeoutMs)
      const head = first.body[0]

      if (head === 0xff) {
        const err = parseErrPacket(first.body)
        if (err.code === "connection_lost") {
          this.closed = true
          this.stream.socket.destroy()
        }
        throw err
      }

      if (head === 0x00) {
        const ok = parseOkPacket(first.body)
        lastResult = {
          rows: [],
          affectedRows: ok.affectedRows,
          insertId: ok.insertId,
          fields: []
        }
        if ((ok.statusFlags & SERVER_MORE_RESULTS_EXISTS) !== 0) {
          continue
        }
        return lastResult
      }

      // Resultset: first packet is column count (lenenc int)
      const colCountInfo = readLenEncInt(first.body, 0)
      const colCount = colCountInfo.value ?? 0
      const cols: Array<ColumnDef> = []

      for (let i = 0; i < colCount; i++) {
        const colPkt = await this.stream.readPacket(this.queryTimeoutMs)
        cols.push(parseColumnDefinition(colPkt.body))
      }

      // Column EOF packet
      const colEof = await this.stream.readPacket(this.queryTimeoutMs)
      if (colEof.body[0] === 0xff) {
        throw parseErrPacket(colEof.body)
      }

      const rows: Array<Row> = []
      let moreResults = false

      while (true) {
        const rowPkt = await this.stream.readPacket(this.queryTimeoutMs)
        if (rowPkt.body[0] === 0xff) {
          throw parseErrPacket(rowPkt.body)
        }
        if (isEofPacket(rowPkt.body)) {
          const statusFlags = rowPkt.body.length >= 5 ? rowPkt.body.readUInt16LE(3) : 0
          moreResults = (statusFlags & SERVER_MORE_RESULTS_EXISTS) !== 0
          break
        }

        if (binaryRows) {
          rows.push(decodeBinaryRow(rowPkt.body, cols) as Row)
        } else {
          const record: Record<string, unknown> = {}
          let offset = 0
          for (let i = 0; i < colCount; i++) {
            const col = cols[i]!
            const cell = readLenEncBytes(rowPkt.body, offset)
            offset = cell.next
            record[col.name] = cell.bytes === null ? null : decodeMySqlTextValue(cell.bytes, col)
          }
          rows.push(record as Row)
        }
      }

      lastResult = {
        rows,
        affectedRows: rows.length,
        insertId: 0,
        fields: cols.map((c) => ({ name: c.name, columnType: c.columnType }))
      }
      if (!moreResults) {
        return lastResult
      }
    }
  }

  /**
   * Executes a parameterized statement via `COM_STMT_PREPARE` (`0x16`) +
   * `COM_STMT_EXECUTE` (`0x17`) + `COM_STMT_CLOSE` (`0x19`).
   */
  queryPreparedPromise<Row = Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>
  ): Promise<MySqlQueryResult<Row>> {
    return this.enqueue(async () => {
      const prepCmd = Buffer.concat([Buffer.from([0x16]), Buffer.from(sql, "utf8")])
      await this.stream.writePacket(0, prepCmd)

      const prepResp = await this.stream.readPacket(this.queryTimeoutMs)
      if (prepResp.body[0] === 0xff) {
        throw parseErrPacket(prepResp.body)
      }
      const stmtId = prepResp.body.readUInt32LE(1)
      const numCols = prepResp.body.readUInt16LE(5)
      const numParams = prepResp.body.readUInt16LE(7)

      if (numParams > 0) {
        for (let i = 0; i < numParams; i++) {
          await this.stream.readPacket(this.queryTimeoutMs)
        }
        await this.stream.readPacket(this.queryTimeoutMs) // EOF
      }
      if (numCols > 0) {
        for (let i = 0; i < numCols; i++) {
          await this.stream.readPacket(this.queryTimeoutMs)
        }
        await this.stream.readPacket(this.queryTimeoutMs) // EOF
      }

      try {
        // Build COM_STMT_EXECUTE (0x17)
        const header = Buffer.alloc(10, 0)
        header[0] = 0x17
        header.writeUInt32LE(stmtId, 1)
        header[5] = 0x00 // CURSOR_TYPE_NO_CURSOR
        header.writeUInt32LE(1, 6) // iteration-count = 1

        const execParts: Array<Buffer> = [header]
        if (numParams > 0) {
          const nullBitmapLen = Math.floor((numParams + 7) / 8)
          const nullBitmap = Buffer.alloc(nullBitmapLen, 0)
          const typesBuf = Buffer.allocUnsafe(numParams * 2)
          const valParts: Array<Buffer> = []

          for (let i = 0; i < numParams; i++) {
            const p = params[i]
            if (p === null || p === undefined) {
              nullBitmap[Math.floor(i / 8)]! |= 1 << (i % 8)
              typesBuf.writeUInt16LE(MYSQL_TYPE_NULL, i * 2)
            } else if (typeof p === "boolean") {
              typesBuf.writeUInt16LE(MYSQL_TYPE_TINY, i * 2)
              valParts.push(Buffer.from([p ? 1 : 0]))
            } else if (typeof p === "number" && Number.isSafeInteger(p)) {
              typesBuf.writeUInt16LE(MYSQL_TYPE_LONGLONG, i * 2)
              const b = Buffer.allocUnsafe(8)
              b.writeBigInt64LE(BigInt(p), 0)
              valParts.push(b)
            } else if (typeof p === "number") {
              typesBuf.writeUInt16LE(MYSQL_TYPE_DOUBLE, i * 2)
              const b = Buffer.allocUnsafe(8)
              b.writeDoubleLE(p, 0)
              valParts.push(b)
            } else if (p instanceof Uint8Array) {
              typesBuf.writeUInt16LE(MYSQL_TYPE_BLOB, i * 2)
              const raw = Buffer.from(p.buffer, p.byteOffset, p.byteLength)
              valParts.push(writeLenEncInt(raw.length), raw)
            } else {
              typesBuf.writeUInt16LE(MYSQL_TYPE_VAR_STRING, i * 2)
              const text =
                p instanceof Date
                  ? p.toISOString()
                  : typeof p === "string"
                    ? p
                    : JSON.stringify(p)
              const strBytes = Buffer.from(text, "utf8")
              valParts.push(writeLenEncInt(strBytes.length), strBytes)
            }
          }

          execParts.push(nullBitmap, Buffer.from([1]), typesBuf, ...valParts)
        }

        await this.stream.writePacket(0, Buffer.concat(execParts))
        return await this.readResultsets<Row>(true)
      } finally {
        const closeBuf = Buffer.allocUnsafe(5)
        closeBuf[0] = 0x19 // COM_STMT_CLOSE (no response from server)
        closeBuf.writeUInt32LE(stmtId, 1)
        await this.stream.writePacket(0, closeBuf).catch(() => undefined)
      }
    })
  }

  query<Row = Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<unknown> | undefined
  ): Effect.Effect<MySqlQueryResult<Row>, MySqlWireError> {
    return Effect.tryPromise({
      try: () => {
        const boundSql =
          params && params.length > 0 ? interpolateMySqlParams(sql, params) : sql
        return this.queryRawPromise<Row>(boundSql)
      },
      catch: (cause) =>
        cause instanceof MySqlWireError
          ? cause
          : new MySqlWireError({
              code: "query_error",
              message: String(cause),
              cause
            })
    })
  }

  queryPrepared<Row = Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>
  ): Effect.Effect<MySqlQueryResult<Row>, MySqlWireError> {
    return Effect.tryPromise({
      try: () => this.queryPreparedPromise<Row>(sql, params),
      catch: (cause) =>
        cause instanceof MySqlWireError
          ? cause
          : new MySqlWireError({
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
        await this.stream.writePacket(0, Buffer.from([0x01])) // COM_QUIT
      }
    } catch {
      // ignore on teardown
    }
    this.stream.socket.destroy()
  }

  close(): Effect.Effect<void> {
    return Effect.promise(() => this.closePromise())
  }
}

function decodeBinaryRow(body: Buffer, cols: ReadonlyArray<ColumnDef>): Record<string, unknown> {
  // Binary row starts with 0x00 header byte, followed by null bitmap with offset 2
  const nullBitmapLen = Math.floor((cols.length + 7 + 2) / 8)
  const nullBitmap = body.subarray(1, 1 + nullBitmapLen)
  let offset = 1 + nullBitmapLen
  const record: Record<string, unknown> = {}

  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!
    const bitPos = i + 2
    const isNull = ((nullBitmap[Math.floor(bitPos / 8)] ?? 0) & (1 << (bitPos % 8))) !== 0
    if (isNull) {
      record[col.name] = null
      continue
    }
    const unsigned = (col.flags & COLUMN_FLAG_UNSIGNED) !== 0
    switch (col.columnType) {
      case MYSQL_TYPE_TINY: {
        record[col.name] = unsigned ? body.readUInt8(offset) : body.readInt8(offset)
        offset += 1
        break
      }
      case MYSQL_TYPE_SHORT:
      case MYSQL_TYPE_YEAR: {
        record[col.name] = unsigned ? body.readUInt16LE(offset) : body.readInt16LE(offset)
        offset += 2
        break
      }
      case MYSQL_TYPE_LONG:
      case MYSQL_TYPE_INT24: {
        record[col.name] = unsigned ? body.readUInt32LE(offset) : body.readInt32LE(offset)
        offset += 4
        break
      }
      case MYSQL_TYPE_LONGLONG: {
        const big = unsigned ? body.readBigUInt64LE(offset) : body.readBigInt64LE(offset)
        offset += 8
        const num = Number(big)
        record[col.name] = Number.isSafeInteger(num) ? num : big.toString(10)
        break
      }
      case MYSQL_TYPE_FLOAT: {
        record[col.name] = body.readFloatLE(offset)
        offset += 4
        break
      }
      case MYSQL_TYPE_DOUBLE: {
        record[col.name] = body.readDoubleLE(offset)
        offset += 8
        break
      }
      case MYSQL_TYPE_DATETIME:
      case MYSQL_TYPE_TIMESTAMP:
      case MYSQL_TYPE_DATE: {
        const len = body[offset] ?? 0
        offset += 1
        if (len === 0) {
          record[col.name] = "0000-00-00T00:00:00.000Z"
        } else {
          const year = body.readUInt16LE(offset)
          const month = body[offset + 2] ?? 1
          const day = body[offset + 3] ?? 1
          let hour = 0
          let min = 0
          let sec = 0
          let micro = 0
          if (len >= 7) {
            hour = body[offset + 4] ?? 0
            min = body[offset + 5] ?? 0
            sec = body[offset + 6] ?? 0
          }
          if (len >= 11) {
            micro = body.readUInt32LE(offset + 7)
          }
          offset += len
          const d = new Date(
            Date.UTC(year, month - 1, day, hour, min, sec, Math.floor(micro / 1000))
          )
          record[col.name] = d.toISOString()
        }
        break
      }
      case MYSQL_TYPE_TIME: {
        const len = body[offset] ?? 0
        offset += 1 + len
        record[col.name] = "00:00:00"
        break
      }
      default: {
        const cell = readLenEncBytes(body, offset)
        offset = cell.next
        record[col.name] =
          cell.bytes === null ? null : decodeMySqlTextValue(cell.bytes, col)
        break
      }
    }
  }
  return record
}
