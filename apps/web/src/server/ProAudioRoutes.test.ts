import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
import { Auth } from "./Auth.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import {
  createProTranscriptMemoryStore,
  makeProAudioRoutes,
  PRO_ASR_2B_RATE_USD_MICROS_PER_MIN
} from "./routes/proAudioRoutes.ts"

const makeAudioHandler = (opts?: {
  readonly initialBalanceMicros?: number
  readonly fetchImpl?: typeof fetch
}) => {
  const now = Date.now()
  const ledger = CreditLedgerService.makeMemory({
    enforceBalance: true,
    initialGrants:
      opts?.initialBalanceMicros && opts.initialBalanceMicros > 0
        ? [
            {
              grantId: "topup_test_1",
              accountId: "acct_audio_pro",
              grantType: "stripe_topup",
              initialMicros: opts.initialBalanceMicros,
              remainingMicros: opts.initialBalanceMicros,
              grantedAtMs: now,
              expiresAtMs: now + 86_400_000,
              githubUserId: "",
              githubLogin: "",
              updatedMs: now
            }
          ]
        : []
  })
  const store = createProTranscriptMemoryStore()
  const layer = makeProAudioRoutes({ store, fetchImpl: opts?.fetchImpl }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Auth.layerDev("acct_audio_pro"),
        Layer.succeed(CreditLedgerService, ledger)
      )
    )
  )
  const { handler, dispose } = HttpRouter.toWebHandler(layer)
  return { handler, dispose, ledger, store }
}

describe("Pro Audio & Voice Routes (Wave T2, #14460)", () => {
  it("POST /api/voice/token enforces USD credits (402) and mints Gemini 4 Live ephemeral token when configured", async () => {
    const prevKey = process.env["GEMINI_API_KEY"]
    process.env["GEMINI_API_KEY"] = "test_gemini_server_key"

    // 1. Zero credits -> 402
    const unpaid = makeAudioHandler({ initialBalanceMicros: 0 })
    try {
      const r402 = await unpaid.handler(
        new Request("http://localhost/api/voice/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      expect(r402.status).toBe(402)
    } finally {
      await unpaid.dispose()
    }

    // 2. Funded Pro account -> mints ephemeral token without user BYOK key
    const paid = makeAudioHandler({
      initialBalanceMicros: 5_000_000,
      fetchImpl: async () =>
        new Response(JSON.stringify({ name: "auth_tokens/ephemeral_pro_1" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    })
    try {
      const r200 = await paid.handler(
        new Request("http://localhost/api/voice/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ voiceName: "Sulafat" })
        })
      )
      expect(r200.status).toBe(200)
      const body = (await r200.json()) as Record<string, unknown>
      expect(body["ok"]).toBe(true)
      expect(body["mode"]).toBe("pro")
      expect(body["authToken"]).toBe("auth_tokens/ephemeral_pro_1")
      expect(body["balanceUsdMicros"]).toBe(5_000_000)
    } finally {
      if (prevKey !== undefined) {
        process.env["GEMINI_API_KEY"] = prevKey
      } else {
        delete process.env["GEMINI_API_KEY"]
      }
      await paid.dispose()
    }
  })

  it("POST /api/audio/transcriptions meters exact USD micros for Cohere Transcribe 2 2B and syncs transcript", async () => {
    const prevAsr = process.env["OA_PRO_ASR_URL"]
    process.env["OA_PRO_ASR_URL"] = "http://pro-asr.internal"
    const paid = makeAudioHandler({
      initialBalanceMicros: 1_000_000,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            language: "en",
            text: "Deploy the two-track architecture to production.",
            segments: [
              { startMs: 0, endMs: 2500, text: "Deploy the two-track architecture", speaker: "spk_0" },
              { startMs: 2500, endMs: 4200, text: "to production.", speaker: "spk_1" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    })
    try {
      // 20-minute long-form meeting (1_200_000 ms) -> 20 * 6000 = 120_000 micros ($0.12)
      const res = await paid.handler(
        new Request("http://localhost/api/audio/transcriptions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            audioBase64: "UklGRg==",
            modelTier: "cohere-transcribe-2-2b",
            durationMs: 1_200_000,
            diarize: true,
            wordTimestamps: true,
            source: "meeting"
          })
        })
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      expect(body["ok"]).toBe(true)
      const expectedCost = 20 * PRO_ASR_2B_RATE_USD_MICROS_PER_MIN
      expect(body["balanceUsdMicros"]).toBe(1_000_000 - expectedCost)
      const transcript = body["transcript"] as Record<string, unknown>
      expect(transcript["mode"]).toBe("pro")
      expect(transcript["syncState"]).toBe("synced")
      expect(transcript["costUsdMicros"]).toBe(expectedCost)

      // Searchable via GET /api/audio/transcripts?q=two-track
      const listRes = await paid.handler(
        new Request("http://localhost/api/audio/transcripts?q=two-track")
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as { transcripts: Array<Record<string, unknown>> }
      expect(listBody.transcripts).toHaveLength(1)

      const summary = await Effect.runPromise(paid.ledger.getAccountSummary("acct_audio_pro"))
      expect(summary.balanceUsdMicros).toBe(1_000_000 - expectedCost)
    } finally {
      if (prevAsr !== undefined) {
        process.env["OA_PRO_ASR_URL"] = prevAsr
      } else {
        delete process.env["OA_PRO_ASR_URL"]
      }
      await paid.dispose()
    }
  })
})
