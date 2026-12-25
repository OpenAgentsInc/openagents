/**
 * Zero-External-Dependency AWS Signature Version 4 (`SigV4`) Client for S3 (`MinIO`)
 * and SQS (`ElasticMQ` / AWS SQS) using pure `fetch` + `node:crypto` HMAC-SHA256 (`#15086`).
 *
 * Strictly isolates credentials per client instance (`credentialsProvider`) without
 * reading ambient `process.env.AWS_*` globals.
 */
import { createHash, createHmac } from "node:crypto"
import { Effect, Schema } from "effect"

export class AwsSigV4Error extends Schema.TaggedError<AwsSigV4Error>()(
  "AwsSigV4Error",
  {
    code: Schema.Literals([
      "credentials_error",
      "http_error",
      "transport_error",
      "xml_parse_error"
    ]),
    service: Schema.Literals(["s3", "sqs"]),
    status: Schema.optional(Schema.Number),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface AwsCredentials {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string | undefined
}

export type AwsCredentialsProvider =
  | AwsCredentials
  | (() => AwsCredentials | Promise<AwsCredentials> | Effect.Effect<AwsCredentials, AwsSigV4Error>)

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex")
}

function hmacSha256(key: string | Uint8Array, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest()
}

export function deriveSigV4SigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, region)
  const kService = hmacSha256(kRegion, service)
  return hmacSha256(kService, "aws4_request")
}

export function formatAmzTimestamps(now: Date): {
  readonly amzDate: string
  readonly dateStamp: string
} {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "")
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8)
  }
}

export function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function encodeCanonicalPath(pathname: string): string {
  if (pathname.length === 0 || pathname === "/") return "/"
  return pathname
    .split("/")
    .map((seg) => rfc3986Encode(decodeURIComponent(seg)))
    .join("/")
}

function buildCanonicalQueryString(searchParams: URLSearchParams): string {
  const pairs: Array<readonly [string, string]> = []
  for (const [k, v] of searchParams.entries()) {
    pairs.push([rfc3986Encode(k), rfc3986Encode(v)])
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  return pairs.map(([k, v]) => `${k}=${v}`).join("&")
}

export interface SignAwsRequestInput {
  readonly method: string
  readonly url: string | URL
  readonly region: string
  readonly service: "s3" | "sqs"
  readonly credentials: AwsCredentials
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: Uint8Array | string | undefined
  readonly now?: Date | undefined
}

export interface SignedAwsRequest {
  readonly url: string
  readonly method: string
  readonly headers: Record<string, string>
  readonly body?: Uint8Array | undefined
}

export function signAwsRequest(input: SignAwsRequestInput): SignedAwsRequest {
  const parsedUrl = typeof input.url === "string" ? new URL(input.url) : new URL(input.url.toString())
  const now = input.now ?? new Date()
  const { amzDate, dateStamp } = formatAmzTimestamps(now)
  const method = input.method.toUpperCase()

  const bodyBytes =
    input.body === undefined
      ? undefined
      : typeof input.body === "string"
        ? new TextEncoder().encode(input.body)
        : input.body

  const payloadHash = sha256Hex(bodyBytes ?? new Uint8Array(0))
  const headersMap = new Map<string, string>()
  if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      headersMap.set(k.toLowerCase(), v.trim())
    }
  }
  headersMap.set("host", parsedUrl.host)
  headersMap.set("x-amz-date", amzDate)
  if (input.service === "s3") {
    headersMap.set("x-amz-content-sha256", payloadHash)
  }
  if (input.credentials.sessionToken) {
    headersMap.set("x-amz-security-token", input.credentials.sessionToken)
  }

  const sortedHeaderKeys = [...headersMap.keys()].sort()
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${(headersMap.get(k) ?? "").replace(/\s+/g, " ")}\n`)
    .join("")
  const signedHeaders = sortedHeaderKeys.join(";")

  const canonicalRequest = [
    method,
    encodeCanonicalPath(parsedUrl.pathname),
    buildCanonicalQueryString(parsedUrl.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n")

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join("\n")

  const signingKey = deriveSigV4SigningKey(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service
  )
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex")
  const authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const outHeaders: Record<string, string> = {}
  for (const [k, v] of headersMap.entries()) {
    if (k === "host") continue
    outHeaders[k] = v
  }
  outHeaders["authorization"] = authorization

  return {
    url: parsedUrl.toString(),
    method,
    headers: outHeaders,
    ...(bodyBytes !== undefined ? { body: bodyBytes } : {})
  }
}

export function presignAwsUrl(input: {
  readonly method?: string | undefined
  readonly url: string | URL
  readonly region: string
  readonly service: "s3" | "sqs"
  readonly credentials: AwsCredentials
  readonly expiresInSeconds: number
  readonly now?: Date | undefined
}): string {
  const parsedUrl = typeof input.url === "string" ? new URL(input.url) : new URL(input.url.toString())
  const now = input.now ?? new Date()
  const { amzDate, dateStamp } = formatAmzTimestamps(now)
  const method = (input.method ?? "GET").toUpperCase()
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`

  parsedUrl.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256")
  parsedUrl.searchParams.set("X-Amz-Credential", `${input.credentials.accessKeyId}/${credentialScope}`)
  parsedUrl.searchParams.set("X-Amz-Date", amzDate)
  parsedUrl.searchParams.set(
    "X-Amz-Expires",
    String(Math.max(1, Math.min(604_800, Math.trunc(input.expiresInSeconds))))
  )
  if (input.credentials.sessionToken) {
    parsedUrl.searchParams.set("X-Amz-Security-Token", input.credentials.sessionToken)
  }
  parsedUrl.searchParams.set("X-Amz-SignedHeaders", "host")

  const canonicalRequest = [
    method,
    encodeCanonicalPath(parsedUrl.pathname),
    buildCanonicalQueryString(parsedUrl.searchParams),
    `host:${parsedUrl.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD"
  ].join("\n")

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join("\n")

  const signingKey = deriveSigV4SigningKey(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service
  )
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex")
  parsedUrl.searchParams.set("X-Amz-Signature", signature)
  return parsedUrl.toString()
}

export function resolveAwsCredentials(
  provider: AwsCredentialsProvider,
  service: "s3" | "sqs"
): Effect.Effect<AwsCredentials, AwsSigV4Error> {
  if (typeof provider !== "function") {
    return Effect.succeed(provider)
  }
  return Effect.gen(function* () {
    const raw = provider()
    if (Effect.isEffect(raw)) {
      return yield* raw
    }
    if (raw instanceof Promise) {
      return yield* Effect.tryPromise({
        try: () => raw,
        catch: (cause) =>
          new AwsSigV4Error({
            code: "credentials_error",
            service,
            message: `Failed resolving isolated ${service.toUpperCase()} credentials: ${String(cause)}`,
            cause
          })
      })
    }
    return raw
  })
}

export interface S3SigV4ClientOptions {
  readonly endpoint: string
  readonly region?: string | undefined
  readonly credentials: AwsCredentialsProvider
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export class S3SigV4Client {
  private readonly endpoint: string
  private readonly region: string
  private readonly credentials: AwsCredentialsProvider
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: S3SigV4ClientOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, "")
    this.region = options.region ?? "us-east-1"
    this.credentials = options.credentials
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  private buildObjectUrl(bucket: string, key?: string | undefined): URL {
    const cleanBucket = encodeURIComponent(bucket)
    if (!key) {
      return new URL(`${this.endpoint}/${cleanBucket}`)
    }
    const cleanKey = key
      .replace(/^\/+/, "")
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
    return new URL(`${this.endpoint}/${cleanBucket}/${cleanKey}`)
  }

  private request(
    method: string,
    url: URL,
    options?: {
      readonly headers?: Readonly<Record<string, string>> | undefined
      readonly body?: Uint8Array | string | undefined
      readonly allowStatuses?: ReadonlyArray<number> | undefined
    }
  ): Effect.Effect<Response, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const creds = yield* resolveAwsCredentials(self.credentials, "s3")
      const signed = signAwsRequest({
        method,
        url,
        region: self.region,
        service: "s3",
        credentials: creds,
        ...(options?.headers !== undefined ? { headers: options.headers } : {}),
        ...(options?.body !== undefined ? { body: options.body } : {})
      })
      const response = yield* Effect.tryPromise({
        try: () =>
          self.fetchImpl(signed.url, {
            method: signed.method,
            headers: signed.headers,
            ...(signed.body !== undefined ? { body: Buffer.from(signed.body) } : {}),
            signal: AbortSignal.timeout(self.timeoutMs)
          }),
        catch: (cause) =>
          new AwsSigV4Error({
            code: "transport_error",
            service: "s3",
            message: `S3 ${method} ${url.pathname} transport failed: ${String(cause)}`,
            cause
          })
      })
      const allowed = options?.allowStatuses ?? []
      if (!response.ok && !allowed.includes(response.status)) {
        const errBody = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () =>
            new AwsSigV4Error({
              code: "http_error",
              service: "s3",
              status: response.status,
              message: `S3 HTTP ${response.status}`
            })
        })
        return yield* new AwsSigV4Error({
          code: "http_error",
          service: "s3",
          status: response.status,
          message: `S3 ${method} ${url.pathname} failed with HTTP ${response.status}: ${errBody.slice(0, 240)}`
        })
      }
      return response
    })
  }

  createBucket(bucket: string): Effect.Effect<void, AwsSigV4Error> {
    return Effect.asVoid(
      this.request("PUT", this.buildObjectUrl(bucket), {
        allowStatuses: [409]
      })
    )
  }

  putObject(
    bucket: string,
    key: string,
    body: Uint8Array | string,
    options?: {
      readonly contentType?: string | undefined
      readonly cacheControl?: string | undefined
    }
  ): Effect.Effect<{ readonly etag: string | null }, AwsSigV4Error> {
    const headers: Record<string, string> = {
      "content-type": options?.contentType ?? "application/octet-stream"
    }
    if (options?.cacheControl) {
      headers["cache-control"] = options.cacheControl
    }
    return Effect.map(
      this.request("PUT", this.buildObjectUrl(bucket, key), { headers, body }),
      (res) => ({ etag: res.headers.get("etag") })
    )
  }

  getObject(bucket: string, key: string): Effect.Effect<Uint8Array | null, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const res = yield* self.request("GET", self.buildObjectUrl(bucket, key), {
        allowStatuses: [404]
      })
      if (res.status === 404) return null
      const ab = yield* Effect.tryPromise({
        try: () => res.arrayBuffer(),
        catch: (cause) =>
          new AwsSigV4Error({
            code: "transport_error",
            service: "s3",
            message: `Failed reading S3 object body for ${bucket}/${key}`,
            cause
          })
      })
      return new Uint8Array(ab)
    })
  }

  deleteObject(bucket: string, key: string): Effect.Effect<void, AwsSigV4Error> {
    return Effect.asVoid(
      this.request("DELETE", this.buildObjectUrl(bucket, key), {
        allowStatuses: [204, 404]
      })
    )
  }

  presignGetObject(
    bucket: string,
    key: string,
    options?: {
      readonly expiresInSeconds?: number | undefined
      readonly responseContentDisposition?: string | undefined
      readonly now?: Date | undefined
    }
  ): Effect.Effect<string, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const creds = yield* resolveAwsCredentials(self.credentials, "s3")
      const url = self.buildObjectUrl(bucket, key)
      if (options?.responseContentDisposition) {
        url.searchParams.set("response-content-disposition", options.responseContentDisposition)
      }
      return presignAwsUrl({
        method: "GET",
        url,
        region: self.region,
        service: "s3",
        credentials: creds,
        expiresInSeconds: options?.expiresInSeconds ?? 600,
        ...(options?.now !== undefined ? { now: options.now } : {})
      })
    })
  }
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

function extractFirstXmlTag(xml: string, tag: string): string | null {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const start = xml.indexOf(open)
  if (start === -1) return null
  const end = xml.indexOf(close, start + open.length)
  if (end === -1) return null
  return unescapeXmlEntities(xml.slice(start + open.length, end))
}

function extractAllXmlBlocks(xml: string, tag: string): ReadonlyArray<string> {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const out: Array<string> = []
  let cursor = 0
  while (cursor < xml.length) {
    const start = xml.indexOf(open, cursor)
    if (start === -1) break
    const end = xml.indexOf(close, start + open.length)
    if (end === -1) break
    out.push(xml.slice(start + open.length, end))
    cursor = end + close.length
  }
  return out
}

export interface SqsReceivedMessage {
  readonly messageId: string
  readonly receiptHandle: string
  readonly body: string
}

export interface SqsSigV4ClientOptions {
  readonly endpoint: string
  readonly region?: string | undefined
  readonly credentials: AwsCredentialsProvider
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export class SqsSigV4Client {
  private readonly endpointUrl: URL
  private readonly region: string
  private readonly credentials: AwsCredentialsProvider
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: SqsSigV4ClientOptions) {
    this.endpointUrl = new URL(options.endpoint)
    this.region = options.region ?? "us-east-1"
    this.credentials = options.credentials
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  private normalizeQueueUrl(queueUrl: string): URL {
    const parsed = new URL(queueUrl)
    const normalized = new URL(this.endpointUrl.toString())
    normalized.pathname = parsed.pathname
    normalized.search = parsed.search
    return normalized
  }

  private sendFormAction(
    targetUrl: URL,
    params: Readonly<Record<string, string>>
  ): Effect.Effect<string, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const creds = yield* resolveAwsCredentials(self.credentials, "sqs")
      const form = new URLSearchParams({
        Version: "2012-11-05",
        ...params
      }).toString()
      const signed = signAwsRequest({
        method: "POST",
        url: targetUrl,
        region: self.region,
        service: "sqs",
        credentials: creds,
        headers: {
          "content-type": "application/x-www-form-urlencoded; charset=utf-8"
        },
        body: form
      })
      const res = yield* Effect.tryPromise({
        try: () =>
          self.fetchImpl(signed.url, {
            method: "POST",
            headers: signed.headers,
            ...(signed.body !== undefined ? { body: Buffer.from(signed.body) } : {}),
            signal: AbortSignal.timeout(self.timeoutMs)
          }),
        catch: (cause) =>
          new AwsSigV4Error({
            code: "transport_error",
            service: "sqs",
            message: `SQS ${params.Action ?? "request"} transport failed: ${String(cause)}`,
            cause
          })
      })
      const text = yield* Effect.tryPromise({
        try: () => res.text(),
        catch: (cause) =>
          new AwsSigV4Error({
            code: "transport_error",
            service: "sqs",
            message: `Failed reading SQS response text: ${String(cause)}`,
            cause
          })
      })
      if (!res.ok) {
        return yield* new AwsSigV4Error({
          code: "http_error",
          service: "sqs",
          status: res.status,
          message: `SQS ${params.Action ?? "request"} failed with HTTP ${res.status}: ${text.slice(0, 240)}`
        })
      }
      return text
    })
  }

  createQueue(queueName: string): Effect.Effect<string, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const xml = yield* self.sendFormAction(self.endpointUrl, {
        Action: "CreateQueue",
        QueueName: queueName
      })
      const rawUrl = extractFirstXmlTag(xml, "QueueUrl")
      if (!rawUrl) {
        return yield* new AwsSigV4Error({
          code: "xml_parse_error",
          service: "sqs",
          message: `SQS CreateQueue response missing <QueueUrl>: ${xml.slice(0, 200)}`
        })
      }
      return self.normalizeQueueUrl(rawUrl).toString()
    })
  }

  sendMessage(
    queueUrl: string,
    messageBody: string,
    options?: { readonly delaySeconds?: number | undefined }
  ): Effect.Effect<{ readonly messageId: string }, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const params: Record<string, string> = {
        Action: "SendMessage",
        MessageBody: messageBody
      }
      if (options?.delaySeconds !== undefined && options.delaySeconds > 0) {
        params.DelaySeconds = String(Math.min(900, Math.trunc(options.delaySeconds)))
      }
      const xml = yield* self.sendFormAction(self.normalizeQueueUrl(queueUrl), params)
      const messageId = extractFirstXmlTag(xml, "MessageId") ?? "sqs-msg"
      return { messageId }
    })
  }

  receiveMessages(
    queueUrl: string,
    options?: {
      readonly maxMessages?: number | undefined
      readonly waitTimeSeconds?: number | undefined
      readonly visibilityTimeoutSeconds?: number | undefined
    }
  ): Effect.Effect<ReadonlyArray<SqsReceivedMessage>, AwsSigV4Error> {
    const self = this
    return Effect.gen(function* () {
      const params: Record<string, string> = {
        Action: "ReceiveMessage",
        MaxNumberOfMessages: String(Math.max(1, Math.min(10, options?.maxMessages ?? 1))),
        WaitTimeSeconds: String(Math.max(0, Math.min(20, options?.waitTimeSeconds ?? 0)))
      }
      if (options?.visibilityTimeoutSeconds !== undefined) {
        params.VisibilityTimeout = String(Math.max(0, Math.trunc(options.visibilityTimeoutSeconds)))
      }
      const xml = yield* self.sendFormAction(self.normalizeQueueUrl(queueUrl), params)
      const blocks = extractAllXmlBlocks(xml, "Message")
      const messages: Array<SqsReceivedMessage> = []
      for (const block of blocks) {
        const messageId = extractFirstXmlTag(block, "MessageId")
        const receiptHandle = extractFirstXmlTag(block, "ReceiptHandle")
        const body = extractFirstXmlTag(block, "Body")
        if (messageId !== null && receiptHandle !== null && body !== null) {
          messages.push({ messageId, receiptHandle, body })
        }
      }
      return messages
    })
  }

  deleteMessage(queueUrl: string, receiptHandle: string): Effect.Effect<void, AwsSigV4Error> {
    return Effect.asVoid(
      this.sendFormAction(this.normalizeQueueUrl(queueUrl), {
        Action: "DeleteMessage",
        ReceiptHandle: receiptHandle
      })
    )
  }
}
