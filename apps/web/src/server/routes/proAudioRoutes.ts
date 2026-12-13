// Firm reason: 1 (Pro authenticated Gemini 4 Live voice token, Cohere Transcribe 2 2B cloud transcription, and synced transcript routes #14460 Wave T2).
import crypto from "node:crypto"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  admitUsdCredit,
  AudioModelTierSchema,
  AudioTranscriptSegmentSchema,
  computeAudioCostUsdMicros,
  OA_SCHEMA_AUDIO_JOB,
  OA_SCHEMA_AUDIO_TRANSCRIPT,
  type AudioTranscriptRecord
} from "@openagentsinc/shared/mode.ts"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  mintGeminiEphemeralToken,
  VOICE_PRESETS
} from "@openagentsinc/voice"
import { Auth, AuthError } from "../Auth.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "../ConvexAdminClient.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

/** Published Pro USD-micros metering rates (per minute of audio). */
export const PRO_ASR_2B_RATE_USD_MICROS_PER_MIN = 6_000 as const // $0.006 / min
export const PRO_ASR_NANO_RATE_USD_MICROS_PER_MIN = 2_000 as const // $0.002 / min
export const PRO_VOICE_LIVE_RATE_USD_MICROS_PER_MIN = 40_000 as const // $0.04 / min
const PRO_VOICE_MIN_ADMIT_BALANCE_MICROS = 10_000 as const // $0.01 minimum balance to open a live session

const ROUTE_PRO_VOICE_TOKEN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/token",
  authScope: "authenticated",
  summary: "Mint an authenticated Pro Gemini 4 Live ephemeral voice token billed to USD credits (no BYOK key required)"
}

const ROUTE_PRO_AUDIO_TRANSCRIBE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/audio/transcriptions",
  authScope: "authenticated",
  summary: "Run Pro cloud audio transcription (Cohere Transcribe 2 2B long-form, diarization, timestamps) metered in USD micros"
}

const ROUTE_LIST_AUDIO_TRANSCRIPTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/audio/transcripts",
  authScope: "authenticated",
  summary: "List or search synced Pro audio transcripts for the signed-in account"
}

const ROUTE_SAVE_AUDIO_TRANSCRIPT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/audio/transcripts",
  authScope: "authenticated",
  summary: "Persist or sync an openagents.audio.transcript.v1 record for the signed-in Pro account"
}

export const PRO_AUDIO_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_PRO_VOICE_TOKEN,
  ROUTE_PRO_AUDIO_TRANSCRIBE,
  ROUTE_LIST_AUDIO_TRANSCRIPTS,
  ROUTE_SAVE_AUDIO_TRANSCRIPT
]

const ProTranscribeBodySchema = Schema.Struct({
  audioBase64: Schema.optional(Schema.String),
  audioUrl: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  modelTier: Schema.optional(
    Schema.Literals(["cohere-transcribe-2-2b", "cohere-transcribe-2-nano", "parakeet-tdt-0.6b-v3"])
  ),
  language: Schema.optional(Schema.String),
  durationMs: Schema.Number,
  diarize: Schema.optional(Schema.Boolean),
  wordTimestamps: Schema.optional(Schema.Boolean),
  source: Schema.optional(Schema.Literals(["dictation", "file", "meeting"]))
})

const SaveTranscriptBodySchema = Schema.Struct({
  transcriptId: Schema.optional(Schema.String),
  source: Schema.Literals(["dictation", "file", "meeting", "voice_live"]),
  modelTier: AudioModelTierSchema,
  language: Schema.optional(Schema.String),
  text: Schema.String,
  segments: Schema.optional(Schema.Array(AudioTranscriptSegmentSchema)),
  durationMs: Schema.optional(Schema.Number),
  costUsdMicros: Schema.optional(Schema.Number),
  createdMs: Schema.optional(Schema.Number)
})

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

export interface ProTranscriptMemoryStore {
  readonly list: (accountId: string, query?: string) => ReadonlyArray<AudioTranscriptRecord>
  readonly save: (accountId: string, record: AudioTranscriptRecord) => AudioTranscriptRecord
}

export function createProTranscriptMemoryStore(): ProTranscriptMemoryStore {
  const byAccount = new Map<string, Map<string, AudioTranscriptRecord>>()
  return {
    list: (accountId, query) => {
      const items = [...(byAccount.get(accountId)?.values() ?? [])].sort(
        (a, b) => b.createdMs - a.createdMs
      )
      const q = (query ?? "").trim().toLowerCase()
      if (!q) return items
      return items.filter((item) => item.text.toLowerCase().includes(q))
    },
    save: (accountId, record) => {
      let map = byAccount.get(accountId)
      if (!map) {
        map = new Map()
        byAccount.set(accountId, map)
      }
      map.set(record.transcriptId, record)
      return record
    }
  }
}

interface ConvexAudioTranscriptDoc {
  readonly transcriptId: string
  readonly accountId: string
  readonly mode: "local" | "pro"
  readonly source: "dictation" | "file" | "meeting" | "voice_live"
  readonly modelTier: AudioTranscriptRecord["modelTier"]
  readonly language: string
  readonly text: string
  readonly segments: ReadonlyArray<{
    readonly startMs: number
    readonly endMs: number
    readonly text: string
    readonly speaker?: string | undefined
  }>
  readonly durationMs: number
  readonly costUsdMicros: number
  readonly syncState: "local_only" | "pending_sync" | "synced"
  readonly createdMs: number
  readonly updatedMs: number
}

export const makeProAudioRoutes = (opts?: {
  readonly store?: ProTranscriptMemoryStore | undefined
  readonly convexAdmin?: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly fetchImpl?: typeof fetch | undefined
}) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const creditLedger = yield* CreditLedgerService
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamProjectStore = teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null
      const convexEnv = opts?.convexAdmin ? null : resolveConvexAdminEnv()
      const convexAdmin =
        opts?.convexAdmin ??
        (opts?.store === undefined && convexEnv !== null
          ? ConvexAdminClient.make(convexEnv)
          : undefined)
      const store = opts?.store ?? createProTranscriptMemoryStore()
      const fetchFn = opts?.fetchImpl ?? globalThis.fetch

      const saveTranscriptEffect = (
        accountId: string,
        record: AudioTranscriptRecord
      ): Effect.Effect<AudioTranscriptRecord> =>
        convexAdmin
          ? convexAdmin
              .mutation<ConvexAudioTranscriptDoc>("audioTranscripts:upsertAudioTranscriptInternal", {
                transcriptId: record.transcriptId,
                accountId,
                mode: record.mode,
                source: record.source,
                modelTier: record.modelTier,
                language: record.language,
                text: record.text,
                segments: record.segments.map((s) => ({
                  startMs: s.startMs,
                  endMs: s.endMs,
                  text: s.text,
                  ...(s.speaker !== undefined ? { speaker: s.speaker } : {})
                })),
                durationMs: record.durationMs,
                costUsdMicros: record.costUsdMicros,
                syncState: record.syncState,
                createdMs: record.createdMs,
                updatedMs: record.createdMs
              })
              .pipe(
                Effect.map(
                  (doc): AudioTranscriptRecord => ({
                    schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
                    transcriptId: doc.transcriptId,
                    mode: doc.mode,
                    source: doc.source,
                    modelTier: doc.modelTier,
                    language: doc.language,
                    text: doc.text,
                    segments: doc.segments,
                    durationMs: doc.durationMs,
                    costUsdMicros: doc.costUsdMicros,
                    syncState: doc.syncState,
                    createdMs: doc.createdMs
                  })
                ),
                Effect.orElseSucceed(() => store.save(accountId, record))
              )
          : Effect.sync(() => store.save(accountId, record))

      const listTranscriptsEffect = (
        accountId: string,
        query?: string
      ): Effect.Effect<ReadonlyArray<AudioTranscriptRecord>> =>
        convexAdmin
          ? convexAdmin
              .query<ReadonlyArray<ConvexAudioTranscriptDoc>>(
                "audioTranscripts:listAudioTranscriptsByAccountInternal",
                {
                  accountId,
                  ...(query !== undefined && query.trim().length > 0 ? { query: query.trim() } : {})
                }
              )
              .pipe(
                Effect.map((rows) =>
                  rows.map(
                    (doc): AudioTranscriptRecord => ({
                      schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
                      transcriptId: doc.transcriptId,
                      mode: doc.mode,
                      source: doc.source,
                      modelTier: doc.modelTier,
                      language: doc.language,
                      text: doc.text,
                      segments: doc.segments,
                      durationMs: doc.durationMs,
                      costUsdMicros: doc.costUsdMicros,
                      syncState: doc.syncState,
                      createdMs: doc.createdMs
                    })
                  )
                ),
                Effect.orElseSucceed(() => store.list(accountId, query))
              )
          : Effect.sync(() => store.list(accountId, query))

      const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
        auth.resolveHeaders(req.headers, req.method)

      const resolveOptionalTeamBilling = (
        principal: {
          readonly accountId: string
          readonly email?: string | undefined
          readonly organizationId?: string | undefined
        },
        req: HttpServerRequest.HttpServerRequest
      ) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const rawHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId =
            (url.searchParams.get("teamId") ??
              url.searchParams.get("team_id") ??
              (typeof rawHeader === "string" ? rawHeader : "")).trim()
          const resolved = yield* resolveEffectiveBillingTarget({
            accountId: principal.accountId,
            email: principal.email,
            organizationId: principal.organizationId,
            requestedTeamId,
            strictTeamMembership: true,
            teamProjectStore,
            creditLedger
          })
          if (!resolved.ok) {
            return { ok: false as const, teamId: resolved.teamId }
          }
          return {
            ok: true as const,
            billingAccountId: resolved.billingAccountId,
            teamId: resolved.billingTeamId
          }
        })

      return [
        declareRoute(ROUTE_PRO_VOICE_TOKEN, (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const billing = yield* resolveOptionalTeamBilling(principal, req)
            if (!billing.ok) {
              return yield* jsonResponse(
                { ok: false, code: "forbidden", error: `You do not have access to team ${billing.teamId}.` },
                403
              )
            }
            const summary = yield* creditLedger.getAccountSummary(billing.billingAccountId)
            if (creditLedger.enforceBalance) {
              const admission = admitUsdCredit({
                track: "pro",
                workKind: "voice_live",
                balanceUsdMicros: summary.balanceUsdMicros,
                estimatedCostUsdMicros: PRO_VOICE_MIN_ADMIT_BALANCE_MICROS
              })
              if (admission !== "allow") {
                return yield* jsonResponse(
                  {
                    ok: false,
                    code: "credits_exhausted_or_expired",
                    error: "Pro USD credits required for cloud realtime voice.",
                    balanceUsdMicros: summary.balanceUsdMicros
                  },
                  402
                )
              }
            }

            const geminiKey = (
              process.env["GEMINI_API_KEY"] ??
              process.env["GOOGLE_GENERATIVE_AI_API_KEY"] ??
              ""
            ).trim()
            if (!geminiKey) {
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "voice_not_configured",
                  error: "Cloud realtime voice is not configured on this server."
                },
                503
              )
            }

            const body = (yield* req.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
              string,
              unknown
            >
            const requestedVoice =
              typeof body["voiceName"] === "string" &&
              VOICE_PRESETS.some((p) => p.voiceName === body["voiceName"])
                ? body["voiceName"]
                : GEMINI_LIVE_DEFAULT_VOICE

            const minted = yield* Effect.tryPromise({
              try: () =>
                mintGeminiEphemeralToken({
                  apiKey: geminiKey,
                  fetchImpl: fetchFn
                }),
              catch: (err) => (err instanceof Error ? err.message : String(err))
            }).pipe(Effect.orElseSucceed(() => null))

            if (!minted) {
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "voice_token_mint_failed",
                  error: "Failed to mint ephemeral realtime voice token."
                },
                502
              )
            }

            return yield* jsonResponse({
              ok: true,
              mode: "pro",
              transport: "gemini_direct",
              authToken: minted.name,
              expiresAt: minted.expireTime,
              model: GEMINI_LIVE_DEFAULT_MODEL,
              voiceName: requestedVoice,
              rateUsdMicrosPerMin: PRO_VOICE_LIVE_RATE_USD_MICROS_PER_MIN,
              balanceUsdMicros: summary.balanceUsdMicros
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof AuthError) {
                return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
              }
              return jsonResponse({ error: "Voice token request failed.", code: "internal_error" }, 500)
            })
          )
        ),

        declareRoute(ROUTE_PRO_AUDIO_TRANSCRIBE, (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
            const parsed = Schema.decodeUnknownOption(ProTranscribeBodySchema)(raw)
            if (parsed._tag === "None") {
              return yield* jsonResponse(
                { error: "Invalid audio transcription request.", code: "invalid_input" },
                400
              )
            }
            const input = parsed.value
            if (!input.audioBase64 && !input.audioUrl) {
              return yield* jsonResponse(
                { error: "Provide audioBase64 or audioUrl.", code: "invalid_input" },
                400
              )
            }
            if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
              return yield* jsonResponse(
                { error: "durationMs must be a non-negative number.", code: "invalid_input" },
                400
              )
            }

            const modelTier = input.modelTier ?? "cohere-transcribe-2-2b"
            const ratePerMin =
              modelTier === "cohere-transcribe-2-nano"
                ? PRO_ASR_NANO_RATE_USD_MICROS_PER_MIN
                : PRO_ASR_2B_RATE_USD_MICROS_PER_MIN
            const estimatedCostUsdMicros = computeAudioCostUsdMicros(input.durationMs, ratePerMin)
            if (estimatedCostUsdMicros < 0) {
              return yield* jsonResponse(
                { error: "Invalid audio duration.", code: "invalid_input" },
                400
              )
            }

            const billing = yield* resolveOptionalTeamBilling(principal, req)
            if (!billing.ok) {
              return yield* jsonResponse(
                { ok: false, code: "forbidden", error: `You do not have access to team ${billing.teamId}.` },
                403
              )
            }
            const summary = yield* creditLedger.getAccountSummary(billing.billingAccountId)
            if (creditLedger.enforceBalance) {
              const admission = admitUsdCredit({
                track: "pro",
                workKind: "audio",
                balanceUsdMicros: summary.balanceUsdMicros,
                estimatedCostUsdMicros
              })
              if (admission !== "allow") {
                return yield* jsonResponse(
                  {
                    ok: false,
                    code: "credits_exhausted_or_expired",
                    error: "Insufficient Pro USD credits for cloud transcription.",
                    estimatedCostUsdMicros,
                    balanceUsdMicros: summary.balanceUsdMicros
                  },
                  402
                )
              }
            }

            const asrUrl = (process.env["OA_PRO_ASR_URL"] ?? "").trim().replace(/\/+$/, "")
            if (!asrUrl) {
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "pro_asr_not_configured",
                  error: "Pro cloud transcription backend (OA_PRO_ASR_URL) is not configured."
                },
                503
              )
            }

            const upstream = yield* Effect.tryPromise({
              try: () =>
                fetchFn(`${asrUrl}/v1/audio/transcriptions`, {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    ...(process.env["OA_PRO_ASR_TOKEN"]
                      ? { authorization: `Bearer ${process.env["OA_PRO_ASR_TOKEN"]}` }
                      : {})
                  },
                  body: JSON.stringify({
                    model: modelTier,
                    language: input.language ?? "auto",
                    diarize: input.diarize ?? true,
                    word_timestamps: input.wordTimestamps ?? true,
                    audio_base64: input.audioBase64,
                    audio_url: input.audioUrl,
                    mime_type: input.mimeType ?? "audio/wav"
                  })
                }),
              catch: () => "asr_upstream_network_error"
            }).pipe(Effect.orElseSucceed(() => null))

            if (!upstream || !upstream.ok) {
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "pro_asr_upstream_error",
                  error: "Pro cloud transcription upstream failed.",
                  status: upstream?.status ?? 502
                },
                502
              )
            }

            const upstreamJson = (yield* Effect.tryPromise({
              try: () => upstream.json() as Promise<Record<string, unknown>>,
              catch: () => "asr_invalid_json"
            }).pipe(Effect.orElseSucceed(() => null))) as Record<string, unknown> | null

            const text = typeof upstreamJson?.["text"] === "string" ? upstreamJson["text"] : ""
            const rawSegments = Array.isArray(upstreamJson?.["segments"])
              ? (upstreamJson["segments"] as Array<Record<string, unknown>>)
              : []
            const segments = rawSegments
              .filter(
                (s) =>
                  typeof s["startMs"] === "number" &&
                  typeof s["endMs"] === "number" &&
                  typeof s["text"] === "string"
              )
              .map((s) => ({
                startMs: Math.trunc(s["startMs"] as number),
                endMs: Math.trunc(s["endMs"] as number),
                text: s["text"] as string,
                ...(typeof s["speaker"] === "string" ? { speaker: s["speaker"] } : {})
              }))

            const jobId = `ajob_${crypto.randomBytes(8).toString("hex")}`
            const transcriptId = `trsc_${crypto.randomBytes(10).toString("hex")}`
            const deducted = yield* creditLedger.deduct({
              accountId: billing.billingAccountId,
              ...(billing.teamId ? { teamId: billing.teamId, actorAccountId: principal.accountId } : {}),
              amountMicros: estimatedCostUsdMicros,
              reason: `Pro audio transcription (${modelTier}, ${jobId})`,
              model: modelTier
            })

            const record: AudioTranscriptRecord = {
              schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
              transcriptId,
              mode: "pro",
              source: input.source ?? "file",
              modelTier,
              language:
                typeof upstreamJson?.["language"] === "string"
                  ? upstreamJson["language"]
                  : (input.language ?? "auto"),
              text,
              segments,
              durationMs: Math.trunc(input.durationMs),
              costUsdMicros: deducted.deductedMicros,
              syncState: "synced",
              createdMs: Date.now()
            }
            const saved = yield* saveTranscriptEffect(principal.accountId, record)

            return yield* jsonResponse({
              ok: true,
              job: {
                schema: OA_SCHEMA_AUDIO_JOB,
                jobId,
                mode: "pro",
                modelTier,
                diarize: input.diarize ?? true,
                wordTimestamps: input.wordTimestamps ?? true,
                durationMs: Math.trunc(input.durationMs),
                costUsdMicros: deducted.deductedMicros,
                status: "completed"
              },
              transcript: saved,
              balanceUsdMicros: deducted.balanceUsdMicros
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof AuthError) {
                return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
              }
              return jsonResponse({ error: "Transcription request failed.", code: "internal_error" }, 500)
            })
          )
        ),

        declareRoute(ROUTE_LIST_AUDIO_TRANSCRIPTS, (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const q = url.searchParams.get("q") ?? undefined
            const transcripts = yield* listTranscriptsEffect(principal.accountId, q)
            return yield* jsonResponse({
              ok: true,
              transcripts
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof AuthError) {
                return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
              }
              return jsonResponse({ error: "Failed to list transcripts.", code: "internal_error" }, 500)
            })
          )
        ),

        declareRoute(ROUTE_SAVE_AUDIO_TRANSCRIPT, (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
            const parsed = Schema.decodeUnknownOption(SaveTranscriptBodySchema)(raw)
            if (parsed._tag === "None") {
              return yield* jsonResponse(
                { error: "Invalid transcript payload.", code: "invalid_input" },
                400
              )
            }
            const input = parsed.value
            const record: AudioTranscriptRecord = {
              schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
              transcriptId:
                input.transcriptId?.trim() || `trsc_${crypto.randomBytes(10).toString("hex")}`,
              mode: "pro",
              source: input.source,
              modelTier: input.modelTier,
              language: (input.language ?? "auto").trim() || "auto",
              text: input.text,
              segments: input.segments ? [...input.segments] : [],
              durationMs: Math.max(0, Math.trunc(input.durationMs ?? 0)),
              costUsdMicros: Math.max(0, Math.trunc(input.costUsdMicros ?? 0)),
              syncState: "synced",
              createdMs: Math.max(0, Math.trunc(input.createdMs ?? Date.now()))
            }
            const saved = yield* saveTranscriptEffect(principal.accountId, record)
            return yield* jsonResponse({ ok: true, transcript: saved })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof AuthError) {
                return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
              }
              return jsonResponse({ error: "Failed to save transcript.", code: "internal_error" }, 500)
            })
          )
        )
      ]
    })
  )

export const ProAudioRoutes = makeProAudioRoutes()
