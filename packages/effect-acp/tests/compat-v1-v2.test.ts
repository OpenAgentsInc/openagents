import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  ACP_EXTENSION_METHODS,
  AcpSchemaV1,
  AcpSchemaV2,
  asciiSafeLabel,
  buildInitializeResponse,
  encodeConfigOptionForGeneration,
  isProviderSafetyRefusal,
  makeAcpClient,
  makeAcpRpcConnection,
  makeMemoryAcpTransportPair,
  normalizeConfigOption,
  normalizeInitializeResponse,
  supportsSessionSteering
} from "../index.ts"

const hasAnyBooleanValue = (value: unknown): boolean => {
  if (typeof value === "boolean") return true
  if (Array.isArray(value)) return value.some(hasAnyBooleanValue)
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (k === "_meta") continue
      if (hasAnyBooleanValue(v)) return true
    }
  }
  return false
}

describe("RE-01 (#14900) — @openagentsinc/effect-acp v1/v2 compat & ASCII label safety", () => {
  it("encodes strict SchemaV1 and SchemaV2 InitializeResponse payloads with zero v2 boolean capability leaks", () => {
    const serverSpec = {
      agentInfo: { name: "psionic-code", version: "0.3.1", title: "Psionic Code" },
      capabilities: {
        loadSession: true,
        session: {
          list: true,
          resume: true,
          close: true,
          delete: true,
          options: true,
          status: true,
          title: true,
          additionalDirectories: true
        },
        prompt: { image: false, audio: false, embeddedContext: true },
        mcp: { stdio: true, http: true, sse: false, acp: false },
        steering: true
      },
      authMethods: []
    }

    const v1Raw = buildInitializeResponse(serverSpec, 1)
    const v1Decoded = Schema.decodeUnknownSync(AcpSchemaV1.InitializeResponse, {
      onExcessProperty: "error"
    })(v1Raw)
    expect(v1Decoded.protocolVersion).toBe(1)
    expect(v1Decoded.agentInfo?.name).toBe("psionic-code")
    expect(v1Decoded.agentCapabilities?.loadSession).toBe(true)
    expect(v1Decoded.agentCapabilities?.promptCapabilities).toEqual({
      image: false,
      audio: false,
      embeddedContext: true
    })
    expect(v1Decoded.agentCapabilities?.mcpCapabilities).toEqual({
      http: true,
      sse: false,
      acp: false
    })
    expect("info" in v1Raw).toBe(false)
    expect("capabilities" in v1Raw).toBe(false)
    expect(supportsSessionSteering(v1Raw)).toBe(true)

    const v2Raw = buildInitializeResponse(serverSpec, 2)
    const v2Decoded = Schema.decodeUnknownSync(AcpSchemaV2.InitializeResponse, {
      onExcessProperty: "error"
    })(v2Raw)
    expect(v2Decoded.protocolVersion).toBe(2)
    expect(v2Decoded.info.name).toBe("psionic-code")
    expect("agentInfo" in v2Raw).toBe(false)
    expect("agentCapabilities" in v2Raw).toBe(false)
    expect(hasAnyBooleanValue(v2Raw["capabilities"])).toBe(false)
    expect(v2Decoded.capabilities?.session?.prompt).toEqual({ embeddedContext: {} })
    expect(v2Decoded.capabilities?.session?.mcp).toEqual({ stdio: {}, http: {} })
    expect(v2Decoded.capabilities?.session?.delete).toEqual({})
    expect(v2Decoded.capabilities?.session?.options).toEqual({})
    expect(v2Decoded.capabilities?.session?.status).toEqual({})
    expect(v2Decoded.capabilities?.session?.title).toEqual({})
    expect(supportsSessionSteering(v2Raw)).toBe(true)
    expect(ACP_EXTENSION_METHODS.session_steering).toBe("_session/steering")

    const norm1 = normalizeInitializeResponse(v1Raw)
    const norm2 = normalizeInitializeResponse(v2Raw)
    expect(norm1.generation).toBe(1)
    expect(norm2.generation).toBe(2)
    expect(norm1.agentCapabilities.prompt).toEqual(norm2.agentCapabilities.prompt)
    expect(norm1.agentCapabilities.mcp).toEqual(norm2.agentCapabilities.mcp)
    expect(supportsSessionSteering(norm1)).toBe(true)
    expect(supportsSessionSteering(norm2)).toBe(true)
  })

  it("normalizes non-ASCII punctuation in asciiSafeLabel and encodes v1 id vs v2 configId configOptions", () => {
    expect(
      asciiSafeLabel("Auto-approve edits — prompt for shell… ‘ask’ “first” • café 🚀")
    ).toBe("Auto-approve edits - prompt for shell... 'ask' \"first\" - cafe -")

    const spec = {
      id: "mode",
      name: "Permission — Mode",
      description: "Choose execution policy…",
      category: "mode",
      type: "select" as const,
      currentValue: "ask",
      options: [
        {
          value: "ask",
          name: "Ask – Confirm",
          description: "Prompt before mutating tools — shell or write…"
        }
      ]
    }

    const v1Opt = encodeConfigOptionForGeneration(spec, 1)
    const v2Opt = encodeConfigOptionForGeneration(spec, 2)

    const parsedV1 = Schema.decodeUnknownSync(AcpSchemaV1.SessionConfigOption, {
      onExcessProperty: "error"
    })(v1Opt)
    const parsedV2 = Schema.decodeUnknownSync(AcpSchemaV2.SessionConfigOption, {
      onExcessProperty: "error"
    })(v2Opt)

    expect("id" in parsedV1 && parsedV1.id === "mode").toBe(true)
    expect("configId" in v1Opt).toBe(false)
    expect("configId" in parsedV2 && parsedV2.configId === "mode").toBe(true)
    expect("id" in v2Opt).toBe(false)
    expect(normalizeConfigOption(v1Opt)?.id).toBe("mode")
    expect(normalizeConfigOption(v2Opt)?.id).toBe("mode")
    expect(parsedV2.name).toBe("Permission - Mode")
    expect(parsedV2.description).toBe("Choose execution policy...")
  })

  it("classifies genuine provider content_filter refusals vs ordinary runtime/network/tool errors", () => {
    expect(isProviderSafetyRefusal({ finishReason: "content_filter" })).toBe(true)
    expect(isProviderSafetyRefusal({ finishReason: "refusal" })).toBe(true)
    expect(isProviderSafetyRefusal({ finishReason: "safety" })).toBe(true)
    expect(
      isProviderSafetyRefusal({ errorMessage: "Provider stopped with content_policy_violation" })
    ).toBe(true)
    expect(isProviderSafetyRefusal({ errorMessage: "OaciBlindRefusalError: blocked" })).toBe(true)

    expect(isProviderSafetyRefusal({ finishReason: "stop" })).toBe(false)
    expect(isProviderSafetyRefusal({ finishReason: "length" })).toBe(false)
    expect(isProviderSafetyRefusal({ errorMessage: "HTTP 500 Internal Server Error" })).toBe(false)
    expect(isProviderSafetyRefusal({ errorMessage: "fetch failed: ECONNREFUSED 127.0.0.1:8093" })).toBe(false)
    expect(isProviderSafetyRefusal({ errorMessage: "ACP turn failed: rate limit 429" })).toBe(false)
  })

  it("isolates sequential v2 promptUntilIdle calls from re-entrant Set listener delivery", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const serverRpc = yield* makeAcpRpcConnection(pair.server)
          const scope = yield* Effect.scope
          let seq = 0

          yield* serverRpc.registerRequestHandler("initialize", () =>
            Effect.succeed({
              protocolVersion: 2,
              info: { name: "test-agent", version: "1.0.0" },
              capabilities: { session: {} }
            })
          )
          yield* serverRpc.registerRequestHandler("session/new", () =>
            Effect.succeed({ sessionId: "sess_seq", configOptions: [] })
          )
          yield* serverRpc.registerRequestHandler("session/prompt", () =>
            Effect.gen(function* () {
              seq += 1
              const current = seq
              const msgId = `msg_${current}`
              yield* Effect.forkIn(
                Effect.yieldNow.pipe(
                  Effect.andThen(
                    serverRpc.notify("session/update", {
                      sessionId: "sess_seq",
                      update: {
                        sessionUpdate: "state_update",
                        state: "idle",
                        stopReason: current === 1 ? "end_turn" : "max_tokens",
                        _meta: { messageId: msgId }
                      }
                    })
                  )
                ),
                scope
              )
              return { messageId: msgId }
            })
          )

          const client = yield* makeAcpClient(pair.client)
          yield* client.initialize({ protocolVersion: 2 })
          yield* client.session.new({ cwd: "/tmp" })

          const r1 = yield* client.session.promptUntilIdle({
            sessionId: "sess_seq",
            prompt: [{ type: "text", text: "first" }]
          })
          const r2 = yield* client.session.promptUntilIdle({
            sessionId: "sess_seq",
            prompt: [{ type: "text", text: "second" }]
          })

          expect(r1.messageId).toBe("msg_1")
          expect(r1.stopReason).toBe("end_turn")
          expect(r1._meta?.["messageId"]).toBe("msg_1")

          expect(r2.messageId).toBe("msg_2")
          expect(r2.stopReason).toBe("max_tokens")
          expect(r2._meta?.["messageId"]).toBe("msg_2")
        })
      )
    )
  })

  const trickyUnicodeSegment = gen.constantFrom(
    "—",
    "–",
    "…",
    "‘",
    "’",
    "“",
    "”",
    "•",
    "→",
    "é",
    "ü",
    "ñ",
    "🚀",
    "日本語",
    "\u00a0",
    "\n",
    "Auto",
    "Mode_1"
  )

  propTest(
    "asciiSafeLabel guarantees 1-byte-per-char printable ASCII safe at every UTF-8 byte slice boundary",
    property(
      gen.array(trickyUnicodeSegment, { minLength: 0, maxLength: 16 }),
      (parts, cx) => {
        const raw = parts.join("")
        const hadNonAscii = Buffer.byteLength(raw, "utf8") !== raw.length
        cx.collect(hadNonAscii ? "multibyte" : "ascii")

        const safe = asciiSafeLabel(raw)
        const buf = Buffer.from(safe, "utf8")

        // 1. Exact 1-byte-per-UTF-16-unit invariant
        expect(buf.length).toBe(safe.length)

        // 2. Strictly printable ASCII 0x20..0x7E
        for (let i = 0; i < safe.length; i += 1) {
          const code = safe.charCodeAt(i)
          expect(code).toBeGreaterThanOrEqual(0x20)
          expect(code).toBeLessThanOrEqual(0x7e)
        }

        // 3. Every raw byte slice 0..buf.length decodes without U+FFFD replacement chars
        for (let cut = 0; cut <= buf.length; cut += 1) {
          const sliced = buf.subarray(0, cut).toString("utf8")
          expect(sliced.includes("\ufffd")).toBe(false)
          expect(sliced.length).toBe(cut)
        }

        // 4. Idempotent
        expect(asciiSafeLabel(safe)).toBe(safe)
      }
    )
  )

  propTest(
    "buildInitializeResponse decodes strictly under SchemaV1/SchemaV2 and round-trips capability flags",
    property(
      gen.constantFrom(1 as const, 2 as const),
      gen.bool(),
      gen.bool(),
      gen.bool(),
      gen.bool(),
      gen.bool(),
      gen.bool(),
      gen.bool(),
      (generation, image, audio, embeddedContext, http, acp, del, steering, cx) => {
        cx.collect(`v${generation}`)
        const raw = buildInitializeResponse(
          {
            agentInfo: { name: "psi", version: "0.3.1" },
            capabilities: {
              loadSession: true,
              session: { list: true, resume: true, close: true, delete: del, options: true, title: true },
              prompt: { image, audio, embeddedContext },
              mcp: { stdio: true, http, sse: false, acp },
              steering
            }
          },
          generation
        )

        if (generation === 1) {
          Schema.decodeUnknownSync(AcpSchemaV1.InitializeResponse, {
            onExcessProperty: "error"
          })(raw)
        } else {
          Schema.decodeUnknownSync(AcpSchemaV2.InitializeResponse, {
            onExcessProperty: "error"
          })(raw)
          expect(hasAnyBooleanValue(raw["capabilities"])).toBe(false)
        }

        const norm = normalizeInitializeResponse(raw)
        expect(norm.generation).toBe(generation)
        expect(norm.agentCapabilities.prompt).toEqual({ image, audio, embeddedContext })
        expect(norm.agentCapabilities.mcp.http).toBe(http)
        expect(norm.agentCapabilities.mcp.acp).toBe(acp)
        expect(norm.agentCapabilities.session.delete).toBe(del)
        expect(supportsSessionSteering(norm)).toBe(steering)
      }
    )
  )
})
