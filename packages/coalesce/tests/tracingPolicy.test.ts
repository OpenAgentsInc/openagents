/**
 * Non-Negotiable Telemetry & 15-Canary PII/Secret Redaction Invariant Suite (`#15085`, `docs/tracing.md`).
 *
 * Plants all 15 synthetic PII/secret canaries across HTTP requests, SQL queries, Redis commands,
 * Cache, Mail, Notifications, Queue/Events, Workflows, `PsionicService`, `CoalesceHostPort`, and a
 * live local `node:http` `echoingProvider` mock server returning `422` echoing the planted secrets
 * in both its response body and headers — asserting:
 *   1. Exact 34-field `EXPORTED_FIELDS` tuple matches `laravel/rust-framework` & `laravel/go-framework`.
 *   2. ZERO (`0`) canary substrings appear anywhere in exported OTel spans or structured log records.
 *   3. Every exported log/span field key is strictly inside `EXPORTED_FIELDS`.
 *   4. Static source scan of `packages/coalesce/src/server/*.ts` verifies structured telemetry keys.
 */
import * as fs from "node:fs"
import * as http from "node:http"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Duration, Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  CoalesceHostPort,
  createCoalesceTearSimulator,
  makePsionicServiceLayer,
  PsionicService
} from "../src/index.js"
import {
  Cache,
  CoalesceApp,
  Event,
  Events,
  EXPORTED_FIELDS,
  exportSafeLogRecord,
  exportSafeSpan,
  isAllowedTelemetryField,
  Mail,
  Mailable,
  Notification,
  Notifications,
  Response,
  sanitizeTelemetryAttributes,
  scrubProviderHttpError,
  Storage,
  Telemetry
} from "../src/server/httpCoreIndex.js"

const EXPECTED_34_FIELDS = [
  "action",
  "asset",
  "attachments",
  "attempt",
  "batch",
  "callback",
  "channel",
  "channels",
  "dialect",
  "duration_ms",
  "error",
  "event",
  "exit_code",
  "id",
  "job",
  "key",
  "location",
  "mailable",
  "mailer",
  "method",
  "path",
  "program",
  "queue",
  "reason",
  "route",
  "sender",
  "socket",
  "socket_id",
  "spans",
  "sql",
  "stack",
  "status",
  "step",
  "store"
] as const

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

describe("Coalesce 34-Field Telemetry & 15-Canary PII Policy", () => {
  it("exports the exact sorted 34-field EXPORTED_FIELDS allowlist shared with Rust & Go", () => {
    expect(EXPORTED_FIELDS.length).toBe(34)
    expect([...EXPORTED_FIELDS]).toEqual([...EXPECTED_34_FIELDS])
    const sorted = [...EXPORTED_FIELDS].sort((a, b) => a.localeCompare(b))
    expect([...EXPORTED_FIELDS]).toEqual(sorted)
  })

  it("sweeps all 15 planted PII/secret canaries across every subsystem + live 422 echoingProvider with 0 leaks", async () => {
    // Spin up a real local HTTP `echoingProvider` mock server returning 422 echoing planted secrets in headers & body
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
              message: `Provider rejected request for ${CANARIES.PlantedEmail} (${CANARIES.PlantedPhone})`,
              echoedRequest: reqBody,
              echoedPrompt: CANARIES.PlantedPrompt,
              echoedSecret: CANARIES.PlantedResponseSecret,
              echoedWebhookSecret: CANARIES.PlantedWebhookSecret
            }
          })
        )
      })
    })

    const providerPort = await new Promise<number>((resolve, reject) => {
      echoingServer.once("error", reject)
      echoingServer.listen(0, "127.0.0.1", () => {
        const addr = echoingServer.address()
        resolve(typeof addr === "object" && addr !== null ? addr.port : 0)
      })
    })

    try {
      const providerUrl = `http://127.0.0.1:${providerPort}/api/v1/chat/completions?sig=${CANARIES.PlantedQueryValue}`

      const telemetryLayer = Telemetry.memoryLayer({
        program: "coalesce-canary-suite",
        captureEffectLogs: true
      })
      const mailLayer = Mail.memoryLayer().pipe(Layer.provideMerge(telemetryLayer))
      const notificationsLayer = Notifications.layer({
        appKey: "canary-oa3e-key-32bytes-0000000000"
      }).pipe(Layer.provideMerge(mailLayer), Layer.provideMerge(telemetryLayer))
      const cacheLayer = Cache.memoryLayer({ storeName: "redis" }).pipe(
        Layer.provideMerge(telemetryLayer)
      )
      const eventsLayer = Events.layer().pipe(Layer.provideMerge(telemetryLayer))
      const storageLayer = Storage.layer({
        defaultDisk: "artifacts",
        disks: {
          artifacts: {
            driver: "s3",
            bucket: "canary-bucket",
            region: "us-east-1",
            endpoint: "https://s3.us-east-1.amazonaws.com",
            credentialsProvider: () => ({
              accessKeyId: "AKIAIOSFODNN7EXAMPLE",
              secretAccessKey: CANARIES.PlantedWebhookSecret
            })
          }
        }
      }).pipe(Layer.provideMerge(telemetryLayer))

      const tearSim = createCoalesceTearSimulator({
        grants: [{ via: ["root", "canary"], capabilities: ["zealot.probe"] }]
      })
      const psionicLayer = makePsionicServiceLayer({
        cloudBaseUrl: `http://127.0.0.1:${providerPort}/api/v1`,
        allowLocalLoopbackCloud: true,
        getCloudBearerToken: () => CANARIES.PlantedBearer
      })

      const fullLayer = Layer.mergeAll(
        telemetryLayer,
        mailLayer,
        notificationsLayer,
        cacheLayer,
        eventsLayer,
        storageLayer,
        tearSim.layer,
        psionicLayer
      )

      // Define HTTP app exercising query, headers, cookies, body, response body, and unhandled exception
      const CanaryReceiptMail = Mailable.define({
        name: "billing.canary-receipt",
        schema: Schema.Struct({
          bodySecret: Schema.String
        }),
        subject: () => CANARIES.PlantedSubject,
        text: (p) => `${CANARIES.PlantedBody} :: ${p.bodySecret}`,
        html: (h, p) => h.div.children(`${CANARIES.PlantedBody} :: ${p.bodySecret}`)
      })

      const CanaryOtpNotification = Notification.define<
        { readonly id: string; readonly email: string; readonly phone: string },
        { readonly code: string }
      >({
        name: "security.otp",
        schema: Schema.Struct({ code: Schema.String }),
        via: () => ["database", "mail", "push"],
        toDatabase: (p) => ({ code: p.code, phone: CANARIES.PlantedPhone }),
        toMail: (u, p) => ({
          to: u.email,
          subject: CANARIES.PlantedSubject,
          text: `${CANARIES.PlantedBody} ${p.code}`
        }),
        toPush: (p) => ({
          title: CANARIES.PlantedSubject,
          body: `${CANARIES.PlantedPhone} ${p.code}`
        })
      })

      const WorkflowCanaryEvent = Event.define("workflow.token.resumed", {
        schema: Schema.Struct({
          secretNote: Schema.String,
          webhookSecret: Schema.String
        })
      })

      const testApp = CoalesceApp.define({
        name: "canary-http-app",
        config: { debug: false },
        layer: telemetryLayer as unknown as Layer.Layer<never>,
        routes: (router) => {
          router.post("/webhooks/ingest", (ctx) => {
            void ctx.body
            return Response.json({
              ok: true,
              echoedOutput: CANARIES.PlantedResponseBody
            })
          })
          router.get("/crash", () =>
            Effect.die(
              new Error(
                `Unhandled failure for ${CANARIES.PlantedEmail} phone=${CANARIES.PlantedPhone} secret=${CANARIES.PlantedResponseSecret}`
              )
            )
          )
        }
      })

      const { spans, logs } = await Effect.runPromise(
        Effect.gen(function* () {
          const telemetry = yield* Telemetry
          const mail = yield* Mail
          const notifications = yield* Notifications
          const cache = yield* Cache
          const events = yield* Events
          const storage = yield* Storage
          const psionic = yield* PsionicService
          const hostPort = yield* CoalesceHostPort

          // 1. HTTP Request with Authorization Bearer, Cookie, Query, Webhook header, and ResponseBody
          const okRes = yield* testApp.handleEffect(
            new Request(
              `http://localhost:3000/webhooks/ingest?token=${encodeURIComponent(CANARIES.PlantedQueryValue)}`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${CANARIES.PlantedBearer}`,
                  Cookie: `oa_session=${CANARIES.PlantedRedisArg}`,
                  "X-Webhook-Secret": CANARIES.PlantedWebhookSecret
                },
                body: JSON.stringify({
                  email: CANARIES.PlantedEmail,
                  phone: CANARIES.PlantedPhone,
                  prompt: CANARIES.PlantedPrompt
                })
              }
            )
          )
          expect(okRes.status).toBe(200)

          // 2. HTTP Unhandled Crash with planted email/phone/responseSecret in Error message + stack
          const crashRes = yield* testApp.handleEffect(
            new Request(
              `http://localhost:3000/crash?sig=${encodeURIComponent(CANARIES.PlantedQueryValue)}`,
              { headers: { Accept: "application/json" } }
            )
          )
          expect(crashRes.status).toBe(500)

          // 3. SQL Bound Parameters, Inline String Literals, and SQL CAST(...) Literals
          yield* telemetry.recordSql({
            dialect: "postgres",
            sql: `SELECT id FROM users WHERE email = $1 AND note = '${CANARIES.PlantedLiteral}' AND tag = CAST('${CANARIES.PlantedCast}' AS TEXT)`,
            bindings: [CANARIES.PlantedSqlBound, CANARIES.PlantedEmail],
            durationMs: 3
          })

          // 4. Redis Command Arguments & Dynamic User Key
          yield* telemetry.recordRedis({
            store: "redis",
            command: "SET",
            key: `session:user:${CANARIES.PlantedEmail}:${CANARIES.PlantedPhone}`,
            args: [CANARIES.PlantedRedisArg, CANARIES.PlantedBearer],
            durationMs: 1
          })

          // 5. Cache remember with PlantedCachedValue
          const cached = yield* cache.remember(
            `billing:token:${CANARIES.PlantedEmail}`,
            Schema.Struct({ secret: Schema.String }),
            Duration.minutes(5),
            () => Effect.succeed({ secret: CANARIES.PlantedCachedValue })
          )
          expect(cached.secret).toBe(CANARIES.PlantedCachedValue)

          // 6. Mail (PlantedEmail, PlantedSubject, PlantedBody)
          yield* mail.send(CanaryReceiptMail, {
            to: CANARIES.PlantedEmail,
            props: { bodySecret: CANARIES.PlantedBody }
          })

          // 7. Notifications (PlantedEmail, PlantedPhone, PlantedSubject, PlantedBody)
          yield* notifications.send(
            {
              id: "usr_canary",
              email: CANARIES.PlantedEmail,
              phone: CANARIES.PlantedPhone
            },
            CanaryOtpNotification,
            { code: CANARIES.PlantedResponseBody }
          )

          // 8. Queue / Workflow / Events with unallowed ad-hoc telemetry keys attempted
          yield* events.dispatch(WorkflowCanaryEvent, {
            secretNote: CANARIES.PlantedBody,
            webhookSecret: CANARIES.PlantedWebhookSecret
          })
          yield* telemetry.emit({
            event: "queue.dispatched",
            queue: "default",
            job: "SendInvoiceJob",
            step: "await-approval",
            // Attempted disallowed PII keys that MUST be stripped:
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
            webhook_secret: CANARIES.PlantedWebhookSecret,
            location: `https://openagents.com/callback?token=${CANARIES.PlantedQueryValue}`
          })

          // 9. Storage presigned URL with secret credentials
          const presignedUrl = yield* storage.disk("artifacts").temporaryUrl("reports/q4.csv", {
            expiresIn: Duration.minutes(10)
          })
          expect(presignedUrl).toContain("X-Amz-Signature=")

          // 10. PsionicService & CoalesceHostPort
          const redactRes = yield* psionic.redact(
            `Prompt: ${CANARIES.PlantedPrompt} Bearer ${CANARIES.PlantedBearer}`
          )
          expect(redactRes.redactionCount).toBeGreaterThanOrEqual(1)
          const probeRes = yield* hostPort.invoke("zealot.probe", {
            text: CANARIES.PlantedPrompt,
            preset: "redact_secrets"
          })
          expect(probeRes.ok).toBe(true)
          yield* telemetry.recordSpan({
            name: "psionic.complete",
            attributes: {
              action: "PsionicService.complete",
              prompt: CANARIES.PlantedPrompt,
              authorization: CANARIES.PlantedBearer
            }
          })

          // 11. Live HTTP `echoingProvider` 422 call echoing planted secrets in body & headers!
          const liveUpstreamRes = yield* Effect.promise(() =>
            fetch(providerUrl, {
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
          )
          expect(liveUpstreamRes.status).toBe(422)
          const rawEchoedBody = yield* Effect.promise(() => liveUpstreamRes.text())
          // Confirm the mock server genuinely echoed our secrets over the wire:
          expect(rawEchoedBody).toContain(CANARIES.PlantedPrompt)
          expect(rawEchoedBody).toContain(CANARIES.PlantedResponseSecret)
          expect(liveUpstreamRes.headers.get("x-echoed-response-secret")).toBe(
            CANARIES.PlantedResponseSecret
          )

          // Pass the raw 422 response body & headers into Telemetry provider error recorder & span exporter:
          yield* telemetry.recordProviderError({
            status: liveUpstreamRes.status,
            provider: "openagents-cloud",
            method: "POST",
            url: providerUrl,
            rawBody: rawEchoedBody,
            headers: liveUpstreamRes.headers
          })
          yield* telemetry.recordSpan({
            name: "ai.provider.http",
            status: "error",
            attributes: {
              method: "POST",
              path: providerUrl,
              status: 422,
              error: `Upstream 422: ${rawEchoedBody}`,
              stack: new Error(`Provider 422: ${rawEchoedBody}`).stack
            }
          })

          return {
            spans: yield* telemetry.exportedSpans,
            logs: yield* telemetry.exportedLogs
          }
        }).pipe(Effect.provide(fullLayer))
      )

      expect(spans.length).toBeGreaterThanOrEqual(4)
      expect(logs.length).toBeGreaterThanOrEqual(4)

      // Assert EVERY exported attribute/field key is strictly inside the 34-field EXPORTED_FIELDS allowlist
      for (const sp of spans) {
        for (const attrKey of Object.keys(sp.attributes)) {
          expect(isAllowedTelemetryField(attrKey)).toBe(true)
        }
        for (const ev of sp.events) {
          for (const evKey of Object.keys(ev.attributes)) {
            expect(isAllowedTelemetryField(evKey)).toBe(true)
          }
        }
      }
      for (const log of logs) {
        for (const fieldKey of Object.keys(log.fields)) {
          expect(isAllowedTelemetryField(fieldKey)).toBe(true)
        }
      }

      // Assert ZERO (`0`) canary substrings appear anywhere in serialized spans or structured logs!
      const serializedExport = JSON.stringify({ spans, logs })
      for (const [canaryName, canaryValue] of Object.entries(CANARIES)) {
        expect(
          serializedExport.includes(canaryValue),
          `Canary ${canaryName} ("${canaryValue}") leaked into telemetry export: ${serializedExport}`
        ).toBe(false)
      }

      // Direct unit verification of exportSafeSpan, exportSafeLogRecord, sanitizeTelemetryAttributes, scrubProviderHttpError
      const directScrubbed = scrubProviderHttpError(
        `Upstream HTTP 422: {"prompt":"${CANARIES.PlantedPrompt}","secret":"${CANARIES.PlantedResponseSecret}"}`
      )
      expect(directScrubbed).not.toContain(CANARIES.PlantedPrompt)
      expect(directScrubbed).not.toContain(CANARIES.PlantedResponseSecret)

      const safeAttrs = sanitizeTelemetryAttributes({
        sql: `SELECT * FROM t WHERE a = '${CANARIES.PlantedLiteral}' AND b = CAST('${CANARIES.PlantedCast}' AS TEXT)`,
        path: `/dl?sig=${CANARIES.PlantedQueryValue}`,
        email: CANARIES.PlantedEmail
      })
      expect(Object.keys(safeAttrs)).toEqual(["sql", "path"])
      expect(JSON.stringify(safeAttrs)).not.toContain(CANARIES.PlantedLiteral)
      expect(JSON.stringify(safeAttrs)).not.toContain(CANARIES.PlantedCast)
      expect(JSON.stringify(safeAttrs)).not.toContain(CANARIES.PlantedQueryValue)

      const safeSpan = exportSafeSpan({
        name: "test.span",
        attributes: { method: "GET", secret: CANARIES.PlantedWebhookSecret }
      })
      const safeLog = exportSafeLogRecord({
        event: "test.log",
        fields: { status: 200, bearer: CANARIES.PlantedBearer }
      })
      expect(JSON.stringify({ safeSpan, safeLog })).not.toContain(CANARIES.PlantedWebhookSecret)
      expect(JSON.stringify({ safeSpan, safeLog })).not.toContain(CANARIES.PlantedBearer)
    } finally {
      await new Promise<void>((resolve) => echoingServer.close(() => resolve()))
    }
  })

  it("statically audits packages/coalesce/src/server/*.ts structured telemetry keys against EXPORTED_FIELDS", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const serverDir = path.resolve(testDir, "../src/server")
    const serverFiles = fs
      .readdirSync(serverDir)
      .filter((f) => f.endsWith(".ts"))
      .sort((a, b) => a.localeCompare(b))

    expect(serverFiles.length).toBeGreaterThanOrEqual(17)

    // Extract object literal keys passed directly to `.emit({ ... })` across all server modules
    const emitCallRegex = /\.emit\(\s*\{([\s\S]*?)\}\s*(?:,|\))/g
    const propKeyRegex = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/gm

    let auditedKeyCount = 0
    for (const fileName of serverFiles) {
      const source = fs.readFileSync(path.join(serverDir, fileName), "utf8")
      for (const callMatch of source.matchAll(emitCallRegex)) {
        const objBody = callMatch[1] ?? ""
        for (const propMatch of objBody.matchAll(propKeyRegex)) {
          const keyName = propMatch[1] ?? ""
          auditedKeyCount += 1
          expect(
            isAllowedTelemetryField(keyName),
            `Disallowed telemetry key "${keyName}" found in src/server/${fileName}`
          ).toBe(true)
        }
      }
    }
    expect(auditedKeyCount).toBeGreaterThanOrEqual(10)
  })
})
