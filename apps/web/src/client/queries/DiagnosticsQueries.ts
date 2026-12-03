import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  DiagnosticsSnapshot,
  EMPTY_DIAGNOSTICS_SNAPSHOT,
  OtlpExportConfig,
  OtlpProtocol
} from "@openagentsinc/shared/diagnostics.ts"
import { DiagnosticsOtlpEnvelopeSchema } from "../services/clientWireSchemas.ts"
import {
  decodeResponseJson,
  fetchSchemaJson,
  readHttpErrorDetail
} from "../services/fetchSchemaJson.ts"

export const DiagnosticsQueryError = Schema.TaggedStruct("DiagnosticsQueryError", {
  message: Schema.String
})
export type DiagnosticsQueryError = typeof DiagnosticsQueryError.Type

export const DiagnosticsOtlpMutationAck = UiSchema.TaggedEnum({
  Saved: { otlp: OtlpExportConfig },
  Failed: { message: Schema.String }
})
export type DiagnosticsOtlpMutationAck = typeof DiagnosticsOtlpMutationAck.Type

export class DiagnosticsQuery extends Query.Service<DiagnosticsQuery>()(
  "openagents/DiagnosticsQuery",
  {
    args: { refresh: Schema.Number },
    success: DiagnosticsSnapshot,
    error: DiagnosticsQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson("/api/diagnostics", DiagnosticsSnapshot, {
          credentials: "same-origin",
          cache: "no-store"
        }),
      catch: (err) => ({
        _tag: "DiagnosticsQueryError" as const,
        message: err instanceof Error ? err.message : String(err)
      })
    })
  )

  static readonly layerSsr = this.toLayer(() => Effect.succeed(EMPTY_DIAGNOSTICS_SNAPSHOT))
}

export class UpdateOtlpConfigCommand extends Command.Service<UpdateOtlpConfigCommand>()(
  "openagents/UpdateOtlpConfig",
  {
    args: {
      enabled: Schema.Boolean,
      endpoint: Schema.String,
      protocol: OtlpProtocol,
      sampleRate: Schema.optional(Schema.Number)
    },
    success: DiagnosticsOtlpMutationAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(({ enabled, endpoint, protocol, sampleRate }) =>
    Effect.promise(async (): Promise<DiagnosticsOtlpMutationAck> => {
      try {
        const res = await fetch("/api/diagnostics/otlp", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            enabled,
            endpoint,
            protocol,
            ...(sampleRate !== undefined ? { sampleRate } : {})
          })
        })
        if (!res.ok) {
          const detail = await readHttpErrorDetail(res)
          return DiagnosticsOtlpMutationAck.Failed({ message: detail.message })
        }
        const { otlp } = await decodeResponseJson(res, DiagnosticsOtlpEnvelopeSchema)
        return DiagnosticsOtlpMutationAck.Saved({ otlp })
      } catch (err) {
        return DiagnosticsOtlpMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(({ enabled, endpoint, protocol, sampleRate }) =>
    Effect.succeed(
      DiagnosticsOtlpMutationAck.Saved({
        otlp: {
          enabled,
          endpoint,
          protocol,
          serviceName: "openagents-control-plane",
          sampleRate: sampleRate ?? 1,
          hasAuthHeaders: false,
          lockedByPolicy: false
        }
      })
    )
  )
}

export const DiagnosticsQueriesBrowser = Layer.mergeAll(DiagnosticsQuery.layerBrowser)
export const DiagnosticsQueriesSsr = Layer.mergeAll(DiagnosticsQuery.layerSsr)
export const DiagnosticsCommandsBrowser = Layer.mergeAll(UpdateOtlpConfigCommand.layerBrowser)
export const DiagnosticsCommandsNoop = Layer.mergeAll(UpdateOtlpConfigCommand.layerNoop)
