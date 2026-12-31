/**
 * `apps/web` (`openagents.com`) Effuse Server Primitives Adoption Suite (`#15089` / Wave C13).
 *
 * Verifies `apps/web/src/server/coalesceHttpHardening.ts` (backed by `@openagentsinc/server-core/server`)
 * and its production `apiRouteHelpers.ts` seam wiring across:
 *   1. `TrustHosts` & `resolveRequestOrigin` host-header poisoning defense.
 *   2. JSON container nesting (`<= 32`), key-count (`<= 1_000`), prototype-pollution stripping,
 *      and URL-encoded query bracket memory-amplification rejection (`decodeBoundedJsonBody`).
 *   3. Cross-origin `Referer`, `//evil`, `/\evil`, and `/login`-loop stripping (`resolveSafeWebBackRedirect`,
 *      `resolveSafeBackPath`, and `sanitizeReturnTo`).
 *   4. Closed 34-field `tracingPolicy` redaction across all 15 synthetic PII/secret canaries +
 *      live local `node:http` `422` `echoingProvider` upstream error bodies and headers.
 */
import http from "node:http"
import { assert, describe, it } from "@effect/vitest"
import {
  EXPORTED_FIELDS as EFFUSE_EXPORTED_FIELDS,
  exportSafeSpan as effuseExportSafeSpan,
  scrubProviderHttpError as effuseScrubProviderHttpError,
  trustHosts as effuseTrustHosts,
  validateTrustedHostHeader as effuseValidateTrustedHostHeader
} from "@openagentsinc/server-core/server"
import { Effect, Result, Schema } from "effect"
import type { HttpServerRequest } from "effect/http"
import {
  assertTrustedWebRequestHost,
  DEFAULT_OPENAGENTS_TRUSTED_HOSTS,
  EXPORTED_FIELDS,
  exportSafeWebLogRecord,
  exportSafeWebSpan,
  inspectWebJsonPayloadBounds,
  inspectWebQueryBounds,
  isTrustedWebRequestHost,
  MAX_CONTAINER_KEY_COUNT,
  MAX_CONTAINER_NESTING_DEPTH,
  resolveOpenAgentsTrustedHosts,
  resolveSafeWebBackRedirect,
  sanitizeWebSpanAttributes,
  scrubWebProviderError,
  TrustHosts,
  tracingPolicy
} from "../server/coalesceHttpHardening.ts"
import {
  decodeBoundedJsonBody,
  resolveRequestOrigin,
  resolveSafeBackPath,
  sanitizeReturnTo
} from "../server/http/apiRouteHelpers.ts"

const CANARIES = {
  PlantedEmail: "planted-address@example.test",
  PlantedPhone: "+15555550142",
  PlantedSubject: "PlantedSubject-Confidential-Invoice-9941",
  PlantedBody: "PlantedBody-Customer-Credit-Note-Secret-8832",
  PlantedPrompt: "PlantedPrompt-Summarize-Customer-SSN-000-11-2222",
  PlantedSqlBound: "PlantedSqlBound-BoundParam-Secret-8812",
  PlantedLiteral: "PlantedLiteral-InlineSqlValue-7731",
  PlantedCast: "PlantedCast-SqlCastSecret-6620",
  PlantedRedisArg: "PlantedRedisArg-SessionPayload-5519",
  PlantedResponseBody: "PlantedResponseBody-HttpOutput-4408",
  PlantedQueryValue: "PlantedQueryValue-SignedUrlToken-3307",
  PlantedCachedValue: "PlantedCachedValue-CachedSecret-2206",
  PlantedBearer: "pat_PlantedBearerSecretToken1105",
  PlantedWebhookSecret: "whsec_PlantedWebhookSecret0094",
  PlantedResponseSecret: "PlantedResponseSecret-EchoedUpstream-9983"
} as const

const makeMockHttpServerRequest = (params: {
  readonly url: string
  readonly originalUrl?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly jsonBody?: unknown
}): HttpServerRequest.HttpServerRequest =>
  ({
    url: params.url,
    originalUrl: params.originalUrl ?? params.url,
    headers: params.headers ?? {},
    json:
      params.jsonBody !== undefined
        ? Effect.succeed(params.jsonBody)
        : Effect.fail(new Error("no body"))
  }) as unknown as HttpServerRequest.HttpServerRequest

describe("Effuse Server Safety & Observability Adoption in apps/web (#15089)", () => {
  it("1. enforces TrustHosts allowlists and blocks poisoned Host / X-Forwarded-Host headers", async () => {
    assert.strictEqual(TrustHosts, effuseTrustHosts)
    assert.isTrue(effuseValidateTrustedHostHeader("openagents.com", DEFAULT_OPENAGENTS_TRUSTED_HOSTS))
    const mw = TrustHosts(DEFAULT_OPENAGENTS_TRUSTED_HOSTS)
    assert.strictEqual(mw.name, "trustHosts")
    assert.include(resolveOpenAgentsTrustedHosts(["preview.example.com"]), "preview.example.com")

    assert.isTrue(isTrustedWebRequestHost("openagents.com"))
    assert.isTrue(isTrustedWebRequestHost("coalesce.openagents.com"))
    assert.isTrue(isTrustedWebRequestHost("staging.openagents.com"))
    assert.isTrue(isTrustedWebRequestHost("localhost:5179"))
    assert.isTrue(isTrustedWebRequestHost("127.0.0.1:4301"))
    assert.isTrue(isTrustedWebRequestHost("[::1]:5179"))

    assert.isFalse(isTrustedWebRequestHost("evil.example.com"))
    assert.isFalse(isTrustedWebRequestHost("openagents.com.evil.example"))
    assert.isFalse(isTrustedWebRequestHost("openagents.com@evil.example"))
    assert.isFalse(isTrustedWebRequestHost("openagents.com/phish"))
    assert.isFalse(isTrustedWebRequestHost("openagents.com, evil.example"))
    assert.isFalse(isTrustedWebRequestHost(undefined))

    const trustedRes = await Effect.runPromise(
      Effect.result(
        assertTrustedWebRequestHost({
          headers: { host: "coalesce.openagents.com" }
        })
      )
    )
    assert.isTrue(Result.isSuccess(trustedRes))
    if (Result.isSuccess(trustedRes)) {
      assert.strictEqual(trustedRes.success, "coalesce.openagents.com")
    }

    const untrustedRes = await Effect.runPromise(
      Effect.result(
        assertTrustedWebRequestHost({
          headers: { host: "attacker.example" }
        })
      )
    )
    assert.isTrue(Result.isFailure(untrustedRes))
    if (Result.isFailure(untrustedRes)) {
      assert.strictEqual(untrustedRes.failure.code, "untrusted_host")
      assert.strictEqual(untrustedRes.failure.status, 400)
    }

    // Seam verification: resolveRequestOrigin rejects injected path/userinfo Host headers
    const poisonedReq = makeMockHttpServerRequest({
      url: "/api/auth/login",
      headers: { host: "openagents.com@evil.example/path" }
    })
    assert.strictEqual(resolveRequestOrigin(poisonedReq), "http://localhost:5173")
  })

  it("2. rejects JSON & URL-encoded memory-amplification payloads (>32 depth, >1,000 keys, prototype pollution)", async () => {
    assert.strictEqual(MAX_CONTAINER_NESTING_DEPTH, 32)
    assert.strictEqual(MAX_CONTAINER_KEY_COUNT, 1_000)

    // Deeply nested JSON (> 32 levels)
    let deepJson: unknown = { leaf: "boom" }
    for (let i = 0; i < 36; i += 1) {
      deepJson = { nested: deepJson }
    }
    const deepRes = inspectWebJsonPayloadBounds(deepJson)
    assert.isFalse(deepRes.ok)
    if (!deepRes.ok) {
      assert.strictEqual(deepRes.error.code, "nesting_depth_exceeded")
      assert.strictEqual(deepRes.error.status, 400)
    }

    // Key-count amplification (> 1,000 keys)
    const wideObj: Record<string, number> = {}
    for (let i = 0; i < 1_005; i += 1) {
      wideObj[`k_${i}`] = i
    }
    const wideRes = inspectWebJsonPayloadBounds(wideObj)
    assert.isFalse(wideRes.ok)
    if (!wideRes.ok) {
      assert.strictEqual(wideRes.error.code, "key_count_exceeded")
    }

    // Prototype pollution stripping on valid payload
    const pollutedRaw = JSON.parse(
      '{"safe":"ok","__proto__":{"polluted":true},"constructor":{"prototype":{"bad":1}}}'
    ) as unknown
    const cleanRes = inspectWebJsonPayloadBounds(pollutedRaw)
    assert.isTrue(cleanRes.ok)
    if (cleanRes.ok) {
      const rec = cleanRes.sanitized as Record<string, unknown>
      assert.strictEqual(rec["safe"], "ok")
      assert.isFalse(Object.prototype.hasOwnProperty.call(rec, "__proto__"))
      assert.isFalse(Object.prototype.hasOwnProperty.call(rec, "constructor"))
    }

    // URL-encoded bracket depth amplification (> 32 brackets)
    const deepBrackets = `a${"[b]".repeat(35)}=1`
    const queryDepthRes = inspectWebQueryBounds(deepBrackets)
    assert.isFalse(queryDepthRes.ok)
    if (!queryDepthRes.ok) {
      assert.strictEqual(queryDepthRes.error.code, "nesting_depth_exceeded")
    }

    // Seam verification: decodeBoundedJsonBody rejects > 1,000 keys before Schema decode
    const SampleSchema = Schema.Struct({ safe: Schema.optional(Schema.String) })
    const wideReq = makeMockHttpServerRequest({
      url: "/api/test",
      jsonBody: wideObj
    })
    const decodeWideRes = await Effect.runPromise(
      Effect.result(decodeBoundedJsonBody(SampleSchema, wideReq))
    )
    assert.isTrue(Result.isFailure(decodeWideRes))
    if (Result.isFailure(decodeWideRes)) {
      assert.strictEqual(decodeWideRes.failure.status, 400)
      assert.include(decodeWideRes.failure.message, "1000")
    }
  })

  it("3. strips cross-origin Referer, protocol-relative //evil, /\\evil, and /login loops on back/return redirects", () => {
    const sameOriginReq = new Request("https://openagents.com/api/action", {
      headers: { Referer: "https://openagents.com/docs/quickstart?tab=curl" }
    })
    assert.strictEqual(
      resolveSafeWebBackRedirect(sameOriginReq, "/chat"),
      "/docs/quickstart?tab=curl"
    )

    const crossOriginReq = new Request("https://openagents.com/api/action", {
      headers: { Referer: "https://evil.example/phishing?next=/chat" }
    })
    assert.strictEqual(resolveSafeWebBackRedirect(crossOriginReq, "/chat"), "/chat")

    const protoRelReq = makeMockHttpServerRequest({
      url: "https://openagents.com/api/action",
      headers: { referer: "//evil.example/steal" }
    })
    assert.strictEqual(resolveSafeBackPath(protoRelReq, "/chat"), "/chat")

    const backslashReq = makeMockHttpServerRequest({
      url: "https://openagents.com/api/action",
      headers: { referer: "/\\evil.example" }
    })
    assert.strictEqual(resolveSafeBackPath(backslashReq, "/chat"), "/chat")

    const loginLoopReq = makeMockHttpServerRequest({
      url: "https://openagents.com/api/action",
      headers: { referer: "https://openagents.com/login?next=%2Fchat" }
    })
    assert.strictEqual(resolveSafeBackPath(loginLoopReq, "/chat"), "/chat")

    // sanitizeReturnTo seam checks
    assert.strictEqual(
      sanitizeReturnTo("/settings/api-keys?created=1"),
      "/settings/api-keys?created=1"
    )
    assert.strictEqual(sanitizeReturnTo("//evil.example"), "/chat")
    assert.strictEqual(sanitizeReturnTo("https://evil.example/steal"), "/chat")
    assert.strictEqual(sanitizeReturnTo("/login?next=/chat"), "/chat")
    assert.strictEqual(sanitizeReturnTo("/login/device?code=ABCD"), "/login/device?code=ABCD")
  })

  it("4. enforces the 34-field tracingPolicy allowlist and scrubs all 15 PII/secret canaries + live 422 echoingProvider", async () => {
    assert.strictEqual(EXPORTED_FIELDS.length, 34)
    assert.strictEqual(tracingPolicy.EXPORTED_FIELDS.length, 34)
    assert.deepEqual(EXPORTED_FIELDS, EFFUSE_EXPORTED_FIELDS)
    assert.strictEqual(tracingPolicy.exportSafeSpan, effuseExportSafeSpan)
    assert.strictEqual(tracingPolicy.scrubProviderHttpError, effuseScrubProviderHttpError)

    const echoingServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const reqBody = Buffer.concat(chunks).toString("utf8")
        res.statusCode = 422
        res.setHeader("Content-Type", "application/json; charset=utf-8")
        res.setHeader("X-Echoed-Secret", CANARIES.PlantedResponseSecret)
        res.setHeader("X-Echoed-Bearer", req.headers.authorization ?? CANARIES.PlantedBearer)
        res.end(
          JSON.stringify({
            error: {
              message: `Upstream rejected ${CANARIES.PlantedEmail} / ${CANARIES.PlantedPhone}`,
              echoedBody: reqBody,
              echoedPrompt: CANARIES.PlantedPrompt,
              echoedSecret: CANARIES.PlantedResponseSecret,
              echoedWebhook: CANARIES.PlantedWebhookSecret
            }
          })
        )
      })
    })

    const port = await new Promise<number>((resolve, reject) => {
      echoingServer.once("error", reject)
      echoingServer.listen(0, "127.0.0.1", () => {
        const addr = echoingServer.address()
        resolve(typeof addr === "object" && addr !== null ? addr.port : 0)
      })
    })

    try {
      const providerUrl = `http://127.0.0.1:${port}/api/v1/chat/completions?token=${CANARIES.PlantedQueryValue}`
      const liveRes = await fetch(providerUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${CANARIES.PlantedBearer}`,
          "X-Webhook-Secret": CANARIES.PlantedWebhookSecret
        },
        body: JSON.stringify({
          prompt: CANARIES.PlantedPrompt,
          email: CANARIES.PlantedEmail,
          phone: CANARIES.PlantedPhone
        })
      })
      assert.strictEqual(liveRes.status, 422)
      const rawEchoedBody = await liveRes.text()
      assert.include(rawEchoedBody, CANARIES.PlantedPrompt)

      const scrubbedErr = scrubWebProviderError({
        status: liveRes.status,
        provider: "openagents-gateway",
        method: "POST",
        url: providerUrl,
        rawBody: rawEchoedBody,
        headers: liveRes.headers
      })

      const safeAttrs = sanitizeWebSpanAttributes({
        action: "gateway.chat.completions",
        method: "POST",
        path: providerUrl,
        location: `https://openagents.com/callback?sig=${CANARIES.PlantedQueryValue}`,
        dialect: "postgres",
        sql: `SELECT * FROM sessions WHERE note = '${CANARIES.PlantedLiteral}' AND label = CAST('${CANARIES.PlantedCast}' AS TEXT)`,
        key: `session:user:${CANARIES.PlantedEmail}:${CANARIES.PlantedPhone}`,
        sender: CANARIES.PlantedEmail,
        id: CANARIES.PlantedBearer,
        status: 422,
        error: `Upstream 422: ${rawEchoedBody}`,
        // Disallowed fields that MUST be stripped:
        email: CANARIES.PlantedEmail,
        phone: CANARIES.PlantedPhone,
        subject: CANARIES.PlantedSubject,
        body: CANARIES.PlantedBody,
        prompt: CANARIES.PlantedPrompt,
        sql_bindings: CANARIES.PlantedSqlBound,
        redis_arg: CANARIES.PlantedRedisArg,
        response_body: CANARIES.PlantedResponseBody,
        cached_value: CANARIES.PlantedCachedValue,
        authorization: `Bearer ${CANARIES.PlantedBearer}`,
        webhook_secret: CANARIES.PlantedWebhookSecret
      })

      const safeSpan = exportSafeWebSpan({
        name: "web.gateway.request",
        status: "error",
        attributes: {
          ...safeAttrs,
          secret: CANARIES.PlantedWebhookSecret
        }
      })

      const safeLog = exportSafeWebLogRecord({
        level: "error",
        event: "provider.http_error",
        fields: {
          status: 422,
          error: scrubbedErr,
          path: providerUrl,
          prompt: CANARIES.PlantedPrompt
        }
      })

      for (const k of Object.keys(safeSpan.attributes)) {
        assert.isTrue(tracingPolicy.isAllowedField(k), `Disallowed span key: ${k}`)
      }
      for (const k of Object.keys(safeLog.fields)) {
        assert.isTrue(tracingPolicy.isAllowedField(k), `Disallowed log key: ${k}`)
      }

      const serialized = JSON.stringify({ scrubbedErr, safeAttrs, safeSpan, safeLog })
      for (const [canaryName, canaryVal] of Object.entries(CANARIES)) {
        assert.isFalse(
          serialized.includes(canaryVal),
          `Canary ${canaryName} ("${canaryVal}") leaked in apps/web telemetry: ${serialized}`
        )
      }
    } finally {
      await new Promise<void>((resolve) => echoingServer.close(() => resolve()))
    }
  })
})
