import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  compilePsionicEngineLayer,
  deriveDurableSpanId,
  deriveDurableTraceId,
  EnginePermissionMode,
  PermissionService,
  redactToolDefinitionsForTelemetry,
  type EngineShadowPolicyEvent,
  type EngineTelemetryMetric
} from "../src/psionic-engine/index.ts"

describe("VAI-06 (#14926): Shadow PermissionService, Durable OTel IDs & Tool Redaction", () => {
  it("1. shadow-mode PermissionService records wouldHaveBlocked + metric without blocking live auto mode, guards Object.hasOwn, and survives throwing observer", async () => {
    const shadowEvents: Array<EngineShadowPolicyEvent> = []
    const metrics: Array<EngineTelemetryMetric> = []

    const layer = compilePsionicEngineLayer({
      sessionId: "sess_vai06_shadow",
      initialPermissionMode: EnginePermissionMode.make("auto"),
      shadowPermissionPolicy: {
        enforce: false,
        shadowMode: EnginePermissionMode.make("dontAsk"),
        perToolBehavior: {
          dangerous_deploy: "deny"
        },
        onDecision: (ev) => {
          shadowEvents.push(ev)
          if (ev.toolName === "throw_observer_test") {
            throw new Error("observer failure must never crash live execution")
          }
        }
      },
      telemetrySink: {
        recordRoundUsage: () => Effect.void,
        recordMetric: (m) =>
          Effect.sync(() => {
            metrics.push(m)
          }),
        flush: () => Effect.void
      }
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const perms = yield* PermissionService

        // Mutating tool allowed in live `auto` mode, flagged as `wouldHaveBlocked: true` under shadow `dontAsk` / `perToolBehavior`
        const res1 = yield* perms.authorizeToolCall({
          toolName: "dangerous_deploy",
          isReadOnly: false,
          rawArgs: '{"env":"prod"}',
          summary: "deploy prod",
          cwd: "/tmp"
        })
        expect(res1.allowed).toBe(true)

        // Prototype-pollution safety: tool named "toString" (read-only) must NOT match Object.prototype.toString!
        const resProto = yield* perms.authorizeToolCall({
          toolName: "toString",
          isReadOnly: true,
          rawArgs: "{}",
          summary: "read-only toString",
          cwd: "/tmp"
        })
        expect(resProto.allowed).toBe(true)

        // Throwing observer must not break live authorization
        const resThrow = yield* perms.authorizeToolCall({
          toolName: "throw_observer_test",
          isReadOnly: false,
          rawArgs: "{}",
          summary: "mutating tool",
          cwd: "/tmp"
        })
        expect(resThrow.allowed).toBe(true)
      }).pipe(Effect.provide(layer))
    )

    expect(shadowEvents[0]?.wouldHaveBlocked).toBe(true)
    expect(shadowEvents[0]?.enforcedAllowed).toBe(true)
    expect(shadowEvents[1]?.wouldHaveBlocked).toBe(false)
    expect(metrics.some((m) => m.name === "psionic.permission.shadow_would_block")).toBe(true)

    // Verify `enforce: true` actively blocks `deny` verdicts
    const enforcedLayer = compilePsionicEngineLayer({
      sessionId: "sess_vai06_enforced",
      initialPermissionMode: EnginePermissionMode.make("auto"),
      shadowPermissionPolicy: {
        enforce: true,
        perToolBehavior: { dangerous_deploy: "deny" }
      }
    })
    const blockedRes = await Effect.runPromise(
      Effect.gen(function* () {
        const perms = yield* PermissionService
        return yield* perms.authorizeToolCall({
          toolName: "dangerous_deploy",
          isReadOnly: false,
          rawArgs: "{}",
          summary: "deploy",
          cwd: "/tmp"
        })
      }).pipe(Effect.provide(enforcedLayer))
    )
    expect(blockedRes.allowed).toBe(false)
  })

  propTest(
    "2. deriveDurableTraceId and deriveDurableSpanId produce deterministic valid non-zero W3C hex IDs",
    property(
      gen.string({ minLength: 1, maxLength: 32 }),
      gen.string({ minLength: 1, maxLength: 32 }),
      gen.int({ min: 1, max: 20 }),
      (sessionId, turnId, round) => {
        const trace1 = deriveDurableTraceId(sessionId, turnId)
        const trace2 = deriveDurableTraceId(sessionId, turnId)
        expect(trace1).toBe(trace2)
        expect(trace1).toMatch(/^[0-9a-f]{32}$/)
        expect(trace1).not.toBe("0".repeat(32))

        const spanRound1 = deriveDurableSpanId(sessionId, turnId, "round", round)
        const spanRound1Again = deriveDurableSpanId(sessionId, turnId, "round", round)
        const spanRoundNext = deriveDurableSpanId(sessionId, turnId, "round", round + 1)

        expect(spanRound1).toBe(spanRound1Again)
        expect(spanRound1).toMatch(/^[0-9a-f]{16}$/)
        expect(spanRound1).not.toBe("0".repeat(16))
        expect(spanRound1).not.toBe(spanRoundNext)
      }
    )
  )

  it("3. redactToolDefinitionsForTelemetry scrubs headers, apiKey, and domainSecrets while preserving JSON Schema properties", () => {
    const rawTool = {
      name: "remote_connector_call",
      description: "Calls remote endpoint",
      apiKey: "super-secret-api-key-12345",
      headers: {
        Authorization: "Bearer sk-live-9876543210abcdef9876543210",
        "X-Custom-Auth": "secret-header"
      },
      networkPolicy: {
        domainSecrets: [
          {
            domain: "api.example.com",
            header: "Authorization",
            value: "Bearer top-secret-domain-token"
          }
        ]
      },
      parameters: {
        type: "object",
        properties: {
          // Schema property named `apiKey` must remain a schema object, NOT "[REDACTED]"!
          apiKey: { type: "string", description: "Target tenant key identifier" },
          query: { type: "string" }
        },
        required: ["query"]
      }
    }

    const [redacted] = redactToolDefinitionsForTelemetry([rawTool])
    expect(redacted?.apiKey).toBe("[REDACTED]")
    expect(redacted?.headers).toEqual({
      Authorization: "[REDACTED]",
      "X-Custom-Auth": "[REDACTED]"
    })
    expect(redacted?.networkPolicy.domainSecrets[0]?.value).toBe("[REDACTED]")
    expect(redacted?.networkPolicy.domainSecrets[0]?.domain).toBe("api.example.com")
    expect(redacted?.parameters.properties.apiKey).toEqual({
      type: "string",
      description: "Target tenant key identifier"
    })
    // Original object was not mutated
    expect(rawTool.apiKey).toBe("super-secret-api-key-12345")
  })
})
