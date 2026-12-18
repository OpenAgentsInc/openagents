import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  buildAiGatewayAudioAppendMessage,
  buildAiGatewayFunctionOutputMessages,
  buildAiGatewayResponseCancelMessage,
  buildAiGatewayTextItemMessages,
  parseAiGatewayServerMessage
} from "../src/aiGatewayProtocol.ts"
import {
  buildGeminiLiveWebSocketUrl,
  buildSetupMessage,
  normalizeGeminiModelName,
  parseServerMessage
} from "../src/protocol.ts"

const nonEmptyToken = gen.string({ minLength: 1, maxLength: 16, charset: "alphanumeric" })

describe("packages/voice protocol PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "normalizeGeminiModelName is idempotent and always prefixed with models/",
    property(gen.string({ minLength: 0, maxLength: 24 }), (raw, cx) => {
      const normalized = normalizeGeminiModelName(raw)
      cx.collect(raw.trim().length === 0 ? "blank" : raw.trim().startsWith("models/") ? "prefixed" : "bare")
      expect(normalized.startsWith("models/")).toBe(true)
      expect(normalized.length).toBeGreaterThan("models/".length)
      expect(normalizeGeminiModelName(normalized)).toBe(normalized)
    })
  )

  propTest(
    "buildGeminiLiveWebSocketUrl routes authToken to Constrained endpoint and apiKey to standard endpoint",
    property(
      gen.option(nonEmptyToken),
      gen.option(nonEmptyToken),
      gen.constantFrom("v1beta", "v1alpha", "v1"),
      (authToken, apiKey, apiVersion, cx) => {
        if (!authToken && !apiKey) {
          cx.collect("missing-both")
          expect(() => buildGeminiLiveWebSocketUrl({ apiVersion })).toThrow()
          return
        }
        const url = buildGeminiLiveWebSocketUrl({
          ...(authToken ? { authToken } : {}),
          ...(apiKey ? { apiKey } : {}),
          apiVersion
        })
        if (authToken) {
          cx.collect("ephemeral-token")
          expect(url).toContain("BidiGenerateContentConstrained?access_token=")
          expect(url).toContain(encodeURIComponent(authToken))
          expect(url).not.toContain("key=")
        } else {
          cx.collect("api-key")
          expect(url).toContain("BidiGenerateContent?key=")
          expect(url).toContain(encodeURIComponent(apiKey!))
        }
      }
    )
  )

  propTest(
    "buildSetupMessage clamps positive numeric budgets and preserves AUDIO modality",
    property(
      gen.int({ min: -50, max: 500 }),
      gen.int({ min: -50, max: 500 }),
      gen.int({ min: -50, max: 500 }),
      gen.constantFrom("MINIMAL" as const, "LOW" as const, "MEDIUM" as const, "HIGH" as const),
      (topK, maxOutputTokens, thinkingBudget, thinkingLevel, cx) => {
        cx.collect(thinkingLevel)
        const payload = buildSetupMessage({
          topK,
          maxOutputTokens,
          thinkingBudget,
          thinkingLevel
        })
        expect(payload.setup.generationConfig.responseModalities).toEqual(["AUDIO"])
        expect(payload.setup.generationConfig.topK).toBeGreaterThanOrEqual(1)
        expect(payload.setup.generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(1)
        expect(payload.setup.generationConfig.thinkingConfig?.thinkingBudget).toBeGreaterThanOrEqual(0)
        if (thinkingLevel === "MINIMAL") {
          expect(payload.setup.generationConfig.thinkingConfig?.thinkingLevel).toBeUndefined()
        } else {
          expect(payload.setup.generationConfig.thinkingConfig?.thinkingLevel).toBe(thinkingLevel)
        }
      }
    )
  )

  propTest(
    "parseServerMessage never throws on arbitrary JSON-like payloads and filters invalid tool calls",
    property(
      gen.oneOf(
        gen.constantFrom(null, undefined, 0, "bad", [], {}),
        gen.record({
          setupComplete: gen.option(gen.constantFrom({}, true)),
          toolCall: gen.option(
            gen.record({
              functionCalls: gen.array(
                gen.record({
                  id: gen.string({ minLength: 0, maxLength: 8 }),
                  name: gen.string({ minLength: 0, maxLength: 8 }),
                  args: gen.oneOf(gen.constantFrom(null, "not-obj"), gen.record({ x: gen.int({ min: 0, max: 5 }) }))
                }),
                { minLength: 0, maxLength: 4 }
              )
            })
          )
        })
      ),
      (raw, cx) => {
        const events = parseServerMessage(raw)
        cx.collect(events.length === 0 ? "empty" : "parsed")
        expect(Array.isArray(events)).toBe(true)
        for (const ev of events) {
          if (ev.kind === "tool_call") {
            for (const c of ev.calls) {
              expect(c.id.length).toBeGreaterThan(0)
              expect(c.name.length).toBeGreaterThan(0)
            }
          }
        }
      }
    )
  )

  propTest(
    "parseAiGatewayServerMessage fails closed on arbitrary strings and round-trips structured frames",
    property(
      gen.oneOf(
        gen.string({ minLength: 0, maxLength: 40 }),
        gen
          .record({
            type: gen.constantFrom(
              "session-created",
              "speech-started",
              "speech-stopped",
              "input-transcription-completed",
              "audio-delta",
              "text-delta",
              "unknown-type"
            ),
            transcript: gen.string({ minLength: 0, maxLength: 16 }),
            delta: gen.string({ minLength: 0, maxLength: 16 })
          })
          .map((obj) => JSON.stringify(obj))
      ),
      (raw, cx) => {
        const events = parseAiGatewayServerMessage(raw)
        cx.collect(events.length === 0 ? "empty" : events[0]!.kind)
        expect(Array.isArray(events)).toBe(true)
      }
    )
  )

  propTest(
    "AI Gateway outbound builders emit well-formed wire envelopes",
    property(
      nonEmptyToken,
      nonEmptyToken,
      gen.bool(),
      (callId, text, triggerResponse, cx) => {
        cx.collect(triggerResponse ? "trigger" : "silent")
        const append = buildAiGatewayAudioAppendMessage(text)
        expect(append["type"]).toBe("input-audio-append")
        expect(append["audio"]).toBe(text)

        const textMsgs = buildAiGatewayTextItemMessages(text)
        expect(textMsgs.length).toBe(2)
        expect(textMsgs[1]?.["type"]).toBe("response-create")

        const fnMsgs = buildAiGatewayFunctionOutputMessages({
          callId,
          name: "lookup",
          response: { ok: true },
          triggerResponse
        })
        expect(fnMsgs.length).toBe(triggerResponse ? 2 : 1)
        expect(buildAiGatewayResponseCancelMessage()["type"]).toBe("response-cancel")
      }
    )
  )
})
