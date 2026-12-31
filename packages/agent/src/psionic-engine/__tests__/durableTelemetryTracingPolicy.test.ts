/**
 * Closed 34-Field `tracingPolicy` & 15-Canary PII/Secret Leak Immunity Suite (`#15089` / Wave C13).
 *
 * Mechanically locks 1:1 parity between `DurableTelemetry.ts` / `TurnLoopService.ts` and
 * `@openagentsinc/server-core/server` (`EXPORTED_FIELDS`, `exportSafeSpan`, `scrubProviderHttpError`) +
 * `@openagentsinc/server-core/ai` (`isLengthTruncatedFinishReason`, `filterLengthTruncatedToolCalls`),
 * and plants all 15 synthetic PII/secret canaries (plus `ghp_`, `sk-`, `oa_live_`, and `pss1.` tokens)
 * across `redactToolDefinitionsForTelemetry`, `scrubSplitEgressText`, simulated OTel/ATIF span
 * attribute exports (`redactSpanAttributesForTelemetry`), and a live local `node:http` `422`
 * `echoingProvider` mock server (`scrubDurableProviderErrorSummary`) — asserting `0` canary bytes leak
 * while JSON Schema `properties` keys (`apiKey`, `password`, `email`, `phone`) stay intact.
 */
import http from "node:http"
import {
  filterLengthTruncatedToolCalls as effuseFilterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason as effuseIsLengthTruncatedFinishReason
} from "@openagentsinc/server-core/ai"
import {
  EXPORTED_FIELDS as EFFUSE_EXPORTED_FIELDS,
  exportSafeSpan as effuseExportSafeSpan,
  isAllowedTelemetryField as effuseIsAllowedTelemetryField,
  scrubProviderHttpError as effuseScrubProviderHttpError
} from "@openagentsinc/server-core/server"
import { describe, expect, it } from "vitest"
import { scrubSplitEgressText } from "../../sandbox/secretScrubber.ts"
import {
  deriveDurableSpanId,
  deriveDurableTraceId,
  DURABLE_TELEMETRY_EXPORTED_FIELDS,
  isAllowedDurableTelemetryField,
  redactSpanAttributesForTelemetry,
  redactToolDefinitionsForTelemetry,
  scrubDurableProviderErrorSummary,
  scrubDurableTelemetryText
} from "../DurableTelemetry.ts"
import {
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason
} from "../TurnLoopService.ts"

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

const EXTRA_PROVIDER_TOKENS = {
  GitHubPat: "ghp_PlantedGitHubPatToken9988776655",
  OpenAiKey: "sk-live-PlantedOpenAiKey1122334455",
  OpenAgentsLiveKey: "oa_live_PlantedOpenAgentsLiveKey667788",
  Oa3eDeviceToken: "pss1.dev-canary-01.secret-HmacPayload990011"
} as const

function assertZeroCanaryLeaks(serialized: string, contextLabel: string): void {
  for (const [name, value] of Object.entries(CANARIES)) {
    expect(
      serialized.includes(value),
      `Canary ${name} ("${value}") leaked in ${contextLabel}: ${serialized}`
    ).toBe(false)
  }
  for (const [name, value] of Object.entries(EXTRA_PROVIDER_TOKENS)) {
    expect(
      serialized.includes(value),
      `Provider token ${name} ("${value}") leaked in ${contextLabel}: ${serialized}`
    ).toBe(false)
  }
}

describe("DurableTelemetry 34-Field Policy & 15-Canary PII/Secret Suite (#15089)", () => {
  it("1. exports the exact sorted 34-field allowlist shared 1:1 with @openagentsinc/server-core/server, Rust, and Go", () => {
    expect(DURABLE_TELEMETRY_EXPORTED_FIELDS.length).toBe(34)
    expect(EFFUSE_EXPORTED_FIELDS.length).toBe(34)
    expect([...DURABLE_TELEMETRY_EXPORTED_FIELDS]).toEqual([...EFFUSE_EXPORTED_FIELDS])
    const sorted = [...DURABLE_TELEMETRY_EXPORTED_FIELDS].sort((a, b) => a.localeCompare(b))
    expect([...DURABLE_TELEMETRY_EXPORTED_FIELDS]).toEqual(sorted)
    for (const field of EFFUSE_EXPORTED_FIELDS) {
      expect(isAllowedDurableTelemetryField(field)).toBe(true)
      expect(effuseIsAllowedTelemetryField(field)).toBe(true)
    }
    expect(isAllowedDurableTelemetryField("sql")).toBe(true)
    expect(isAllowedDurableTelemetryField("path")).toBe(true)
    expect(isAllowedDurableTelemetryField("error")).toBe(true)
    expect(isAllowedDurableTelemetryField("email")).toBe(false)
    expect(isAllowedDurableTelemetryField("prompt")).toBe(false)
    expect(isAllowedDurableTelemetryField("authorization")).toBe(false)
    expect(effuseIsAllowedTelemetryField("email")).toBe(false)
    expect(effuseIsAllowedTelemetryField("prompt")).toBe(false)
    expect(effuseIsAllowedTelemetryField("authorization")).toBe(false)

    // Cross-check TurnLoopService finish-reason truncation guard parity with @openagentsinc/server-core/ai
    for (const reason of [
      "length",
      "LENGTH",
      "max_tokens",
      "MAX_TOKENS",
      "model_context_window_exceeded",
      "stop",
      "tool_calls",
      null,
      undefined
    ]) {
      expect(isLengthTruncatedFinishReason(reason)).toBe(
        effuseIsLengthTruncatedFinishReason(reason)
      )
      const sampleCalls = [{ id: "call_1", name: "bash", arguments: "{}" }]
      expect(filterLengthTruncatedToolCalls(sampleCalls, reason)).toEqual(
        effuseFilterLengthTruncatedToolCalls(sampleCalls, reason)
      )
    }
  })

  it("2. redactToolDefinitionsForTelemetry scrubs all 15 canaries + ghp_/sk-/oa_live_/pss1. tokens while preserving JSON Schema properties", () => {
    const rawTool = {
      name: "billing_webhook_dispatcher",
      description: `Dispatches receipts for ${CANARIES.PlantedEmail} (${CANARIES.PlantedPhone}) using Bearer ${CANARIES.PlantedBearer} ${EXTRA_PROVIDER_TOKENS.GitHubPat} ${EXTRA_PROVIDER_TOKENS.OpenAiKey} ${EXTRA_PROVIDER_TOKENS.OpenAgentsLiveKey} ${EXTRA_PROVIDER_TOKENS.Oa3eDeviceToken} ?sig=${CANARIES.PlantedQueryValue}`,
      apiKey: EXTRA_PROVIDER_TOKENS.OpenAgentsLiveKey,
      webhookSecret: CANARIES.PlantedWebhookSecret,
      email: CANARIES.PlantedEmail,
      phone: CANARIES.PlantedPhone,
      subject: CANARIES.PlantedSubject,
      body: undefined,
      prompt: CANARIES.PlantedPrompt,
      sql_bindings: [CANARIES.PlantedSqlBound, CANARIES.PlantedLiteral, CANARIES.PlantedCast],
      redis_arg: CANARIES.PlantedRedisArg,
      response_body: CANARIES.PlantedResponseBody,
      cached_value: CANARIES.PlantedCachedValue,
      secret_key: CANARIES.PlantedResponseSecret,
      headers: {
        Authorization: `Bearer ${CANARIES.PlantedBearer}`,
        "X-Webhook-Secret": CANARIES.PlantedWebhookSecret,
        "X-Custom-Body": CANARIES.PlantedBody
      },
      networkPolicy: {
        domainSecrets: [
          {
            domain: "billing.example.com",
            header: "Authorization",
            value: `Bearer ${EXTRA_PROVIDER_TOKENS.Oa3eDeviceToken}`,
            secret: CANARIES.PlantedResponseSecret,
            token: EXTRA_PROVIDER_TOKENS.GitHubPat
          }
        ]
      },
      parameters: {
        type: "object",
        properties: {
          apiKey: { type: "string", description: "Tenant API key handle" },
          password: { type: "string", description: "Account password" },
          email: { type: "string", description: "Customer email parameter" },
          phone: { type: "string", description: "Customer phone parameter" },
          webhookSecret: { type: "string", description: "Signing secret identifier" }
        },
        required: ["email"]
      }
    }

    const [redacted] = redactToolDefinitionsForTelemetry([rawTool])
    expect(redacted).toBeDefined()

    // Verify JSON Schema `properties` keys and nested schema objects remain intact!
    expect(redacted?.parameters.properties.apiKey).toEqual({
      type: "string",
      description: "Tenant API key handle"
    })
    expect(redacted?.parameters.properties.password).toEqual({
      type: "string",
      description: "Account password"
    })
    expect(redacted?.parameters.properties.email).toEqual({
      type: "string",
      description: "Customer email parameter"
    })
    expect(redacted?.parameters.properties.phone).toEqual({
      type: "string",
      description: "Customer phone parameter"
    })
    expect(redacted?.parameters.properties.webhookSecret).toEqual({
      type: "string",
      description: "Signing secret identifier"
    })
    expect(redacted?.networkPolicy.domainSecrets[0]?.domain).toBe("billing.example.com")
    expect(redacted?.networkPolicy.domainSecrets[0]?.value).toBe("[REDACTED]")

    assertZeroCanaryLeaks(JSON.stringify(redacted), "redactToolDefinitionsForTelemetry")
  })

  it("3. scrubSplitEgressText & scrubDurableTelemetryText scrub all 15 canaries across raw, Base64, URL-encoded, and KEY=VALUE forms", () => {
    const allCanaryValues = [...Object.values(CANARIES), ...Object.values(EXTRA_PROVIDER_TOKENS)]

    const compositeEgressPayload = [
      `To: ${CANARIES.PlantedEmail} Tel: ${CANARIES.PlantedPhone}`,
      `Authorization: Bearer ${CANARIES.PlantedBearer}`,
      `WEBHOOK_SECRET=${CANARIES.PlantedWebhookSecret}`,
      `GITHUB_TOKEN=${EXTRA_PROVIDER_TOKENS.GitHubPat}`,
      `OPENAI_API_KEY=${EXTRA_PROVIDER_TOKENS.OpenAiKey}`,
      `OA_LIVE_KEY=${EXTRA_PROVIDER_TOKENS.OpenAgentsLiveKey}`,
      `DEVICE_PAIR_TOKEN=${EXTRA_PROVIDER_TOKENS.Oa3eDeviceToken}`,
      `subject=${Buffer.from(CANARIES.PlantedSubject, "utf8").toString("base64")}`,
      `body=${encodeURIComponent(CANARIES.PlantedBody)}`,
      `prompt=${CANARIES.PlantedPrompt}`,
      `sqlBound=${CANARIES.PlantedSqlBound}`,
      `sqlLit=${CANARIES.PlantedLiteral}`,
      `sqlCast=${CANARIES.PlantedCast}`,
      `redisArg=${Buffer.from(CANARIES.PlantedRedisArg, "utf8").toString("hex")}`,
      `respBody=${CANARIES.PlantedResponseBody}`,
      `https://example.test/download?sig=${CANARIES.PlantedQueryValue}`,
      `cached=${CANARIES.PlantedCachedValue}`,
      `echoed=${CANARIES.PlantedResponseSecret}`
    ].join("\n")

    const splitScrubbed = scrubSplitEgressText(compositeEgressPayload, {
      secrets: allCanaryValues
    })
    expect(splitScrubbed.redactedCount).toBeGreaterThanOrEqual(15)
    assertZeroCanaryLeaks(splitScrubbed.text, "scrubSplitEgressText")
    expect(splitScrubbed.text).not.toContain(
      Buffer.from(CANARIES.PlantedSubject, "utf8").toString("base64")
    )
    expect(splitScrubbed.text).not.toContain(
      Buffer.from(CANARIES.PlantedRedisArg, "utf8").toString("hex")
    )

    // Intrinsic PII + token scrubbing without pre-registering secrets (including identifier-only pss1.a.b)
    const dottedPss1 = "pss1.dev_canary_01.secretHmacPayload990011"
    const intrinsic = scrubDurableTelemetryText(
      `Contact ${CANARIES.PlantedEmail} or ${CANARIES.PlantedPhone} with ${CANARIES.PlantedBearer} ${CANARIES.PlantedWebhookSecret} ${EXTRA_PROVIDER_TOKENS.GitHubPat} ${EXTRA_PROVIDER_TOKENS.OpenAiKey} ${EXTRA_PROVIDER_TOKENS.OpenAgentsLiveKey} ${EXTRA_PROVIDER_TOKENS.Oa3eDeviceToken} ${dottedPss1} ?token=${CANARIES.PlantedQueryValue}`
    )
    expect(intrinsic).not.toContain(dottedPss1)
    expect(intrinsic).not.toContain(CANARIES.PlantedEmail)
    expect(intrinsic).not.toContain(CANARIES.PlantedPhone)
    expect(intrinsic).not.toContain(CANARIES.PlantedBearer)
    expect(intrinsic).not.toContain(CANARIES.PlantedWebhookSecret)
    expect(intrinsic).not.toContain(CANARIES.PlantedQueryValue)
    for (const tok of Object.values(EXTRA_PROVIDER_TOKENS)) {
      expect(intrinsic).not.toContain(tok)
    }
  })

  it("4. redactSpanAttributesForTelemetry & live 422 echoingProvider scrub all 15 canaries across OTel/ATIF span exports", async () => {
    const echoingServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const reqBody = Buffer.concat(chunks).toString("utf8")
        res.statusCode = 422
        res.setHeader("Content-Type", "application/json; charset=utf-8")
        res.setHeader("X-Echoed-Response-Secret", CANARIES.PlantedResponseSecret)
        res.setHeader("X-Echoed-Bearer", req.headers.authorization ?? CANARIES.PlantedBearer)
        res.setHeader("X-Echoed-Webhook", CANARIES.PlantedWebhookSecret)
        res.end(
          JSON.stringify({
            error: {
              code: "invalid_prompt",
              message: `Rejected for ${CANARIES.PlantedEmail} (${CANARIES.PlantedPhone})`,
              echoedRequest: reqBody,
              echoedPrompt: CANARIES.PlantedPrompt,
              echoedSecret: CANARIES.PlantedResponseSecret,
              echoedTokens: EXTRA_PROVIDER_TOKENS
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
      const providerUrl = `http://127.0.0.1:${port}/v1/chat/completions?sig=${CANARIES.PlantedQueryValue}`
      const upstreamRes = await fetch(providerUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${CANARIES.PlantedBearer}`,
          "X-Webhook-Secret": CANARIES.PlantedWebhookSecret
        },
        body: JSON.stringify({
          prompt: CANARIES.PlantedPrompt,
          email: CANARIES.PlantedEmail,
          phone: CANARIES.PlantedPhone,
          body: CANARIES.PlantedBody
        })
      })
      expect(upstreamRes.status).toBe(422)
      const rawEchoedBody = await upstreamRes.text()
      expect(rawEchoedBody).toContain(CANARIES.PlantedPrompt)
      expect(rawEchoedBody).toContain(CANARIES.PlantedResponseSecret)

      const providerSummary = scrubDurableProviderErrorSummary({
        status: upstreamRes.status,
        provider: "echoing-upstream",
        method: "POST",
        url: providerUrl,
        rawBody: rawEchoedBody,
        headers: upstreamRes.headers
      })
      const effuseProviderSummary = effuseScrubProviderHttpError({
        status: upstreamRes.status,
        provider: "echoing-upstream",
        method: "POST",
        url: providerUrl,
        rawBody: rawEchoedBody,
        headers: upstreamRes.headers
      })
      expect(providerSummary).toBe(effuseProviderSummary)
      assertZeroCanaryLeaks(providerSummary, "scrubDurableProviderErrorSummary(object)")
      assertZeroCanaryLeaks(effuseProviderSummary, "effuseScrubProviderHttpError(object)")

      const traceId = deriveDurableTraceId("sess_c13", "turn_1")
      const spanId = deriveDurableSpanId("sess_c13", "turn_1", "round", 1)

      const rawTelemetryAttrs = {
        action: "provider.request",
        method: "POST",
        path: providerUrl,
        location: `https://example.test/cb?token=${CANARIES.PlantedQueryValue}`,
        dialect: "postgres",
        sql: `SELECT id FROM invoices WHERE note = '${CANARIES.PlantedLiteral}' AND tag = CAST('${CANARIES.PlantedCast}' AS TEXT)`,
        key: `cache:invoice:${CANARIES.PlantedEmail}:${CANARIES.PlantedPhone}`,
        sender: CANARIES.PlantedEmail,
        id: CANARIES.PlantedBearer,
        status: 422,
        error: `Upstream HTTP 422: ${rawEchoedBody}`,
        stack: new Error(`Upstream 422: ${rawEchoedBody}`).stack,
        // Disallowed PII/secret fields that MUST be dropped unconditionally:
        email: CANARIES.PlantedEmail,
        phone: CANARIES.PlantedPhone,
        subject: CANARIES.PlantedSubject,
        body: CANARIES.PlantedBody,
        prompt: CANARIES.PlantedPrompt,
        sql_bindings: [CANARIES.PlantedSqlBound],
        redis_arg: CANARIES.PlantedRedisArg,
        response_body: CANARIES.PlantedResponseBody,
        cached_value: CANARIES.PlantedCachedValue,
        authorization: `Bearer ${EXTRA_PROVIDER_TOKENS.Oa3eDeviceToken}`,
        webhook_secret: CANARIES.PlantedWebhookSecret,
        apiKey: EXTRA_PROVIDER_TOKENS.OpenAgentsLiveKey
      }

      const exportedOtelSpan = {
        traceId,
        spanId,
        attributes: redactSpanAttributesForTelemetry(rawTelemetryAttrs)
      }
      const effuseSafeSpan = effuseExportSafeSpan({
        name: "provider.request",
        traceId,
        spanId,
        status: "error",
        attributes: rawTelemetryAttrs
      })

      for (const attrKey of Object.keys(exportedOtelSpan.attributes)) {
        expect(isAllowedDurableTelemetryField(attrKey)).toBe(true)
      }
      for (const attrKey of Object.keys(effuseSafeSpan.attributes)) {
        expect(isAllowedDurableTelemetryField(attrKey)).toBe(true)
      }
      assertZeroCanaryLeaks(JSON.stringify(exportedOtelSpan), "OTel/ATIF span export")
      assertZeroCanaryLeaks(JSON.stringify(effuseSafeSpan), "@openagentsinc/server-core/server exportSafeSpan")
    } finally {
      await new Promise<void>((resolve) => echoingServer.close(() => resolve()))
    }
  })
})
