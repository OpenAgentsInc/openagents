import { Schema } from "effect"

export const ZeratulRuntimeIdSchema = Schema.Literals([
  "local-metal",
  "openagents-cloud",
  "hybrid-routing",
  "air-gapped-tee"
])
export type ZeratulRuntimeId = typeof ZeratulRuntimeIdSchema.Type

export const ZeratulProfileIdSchema = Schema.Literals(["frugal", "balanced", "max-speed"])
export type ZeratulProfileId = typeof ZeratulProfileIdSchema.Type

export const ZeratulRoutePreviewRequestSchema = Schema.Struct({
  runtime: ZeratulRuntimeIdSchema,
  profile: ZeratulProfileIdSchema,
  effortLevel: Schema.Number,
  promptPreset: Schema.Number
})
export type ZeratulRoutePreviewRequest = typeof ZeratulRoutePreviewRequestSchema.Type

export const ZeratulRoutePreviewReceiptSchema = Schema.Struct({
  tier: Schema.String,
  model: Schema.String,
  latencyMs: Schema.Number,
  gaUsd: Schema.String,
  cartridges: Schema.Array(Schema.String),
  verdict: Schema.String
})
export type ZeratulRoutePreviewReceipt = typeof ZeratulRoutePreviewReceiptSchema.Type

export const ZeratulPagePropsSchema = Schema.Struct({
  releaseTag: Schema.String,
  initialTheme: Schema.Number,
  initialFrosted: Schema.Boolean,
  initialRuntime: ZeratulRuntimeIdSchema
})
export type ZeratulPageProps = typeof ZeratulPagePropsSchema.Type

export const ZeratulPageEnvelopeSchema = Schema.Struct({
  component: Schema.String,
  props: ZeratulPagePropsSchema
})

export function evaluateZeratulRoutePreview(
  req: ZeratulRoutePreviewRequest
): ZeratulRoutePreviewReceipt {
  const level = Math.max(0, Math.min(6, Math.round(req.effortLevel)))
  if (req.runtime === "local-metal" || (req.profile === "frugal" && level <= 2)) {
    return {
      tier: "S1_LOCAL_FAST",
      model: "PQ4A (Qwen4-35B-A3B + DFlash2)",
      latencyMs: 14.6,
      gaUsd: "$0.0000",
      cartridges: ["oa.zealot.evidence", "oa.zealot.verify", "/dev/tassadar"],
      verdict: "ALLOW_STOP · 54 tok/s local Metal 4"
    }
  }
  if (req.runtime === "air-gapped-tee") {
    return {
      tier: "S2_CONFIDENTIAL_TEE",
      model: "H100 ZDR Enclave · PQ4A + Zealot-350M",
      latencyMs: 38.4,
      gaUsd: "$0.0000",
      cartridges: ["oa.zealot.flag-sec", "oa.zealot.verify", "tee-attest"],
      verdict: "ATTESTED_ZDR · 0 bytes persisted"
    }
  }
  if (level >= 5 || req.promptPreset === 2) {
    return {
      tier: "S2_CARBON_DEEP",
      model: "google/gemini-4-carbon (OpenAgents API)",
      latencyMs: 1840,
      gaUsd: "$0.2189",
      cartridges: ["oa.zealot.route-agy", "oa.zealot.metaattn", "dragoon-compact"],
      verdict: "S1 pre-survey (2.1ms) -> 3.4K packet to Carbon"
    }
  }
  return {
    tier: "S1_SURVEY_THEN_S2_NEON",
    model: "google/gemini-4-neon (OpenAgents API)",
    latencyMs: 645,
    gaUsd: "$0.1760",
    cartridges: ["oa.zealot.route-agy", "oa.zealot.evidence", "dragoon-apply"],
    verdict: "3.73x lower published GA cost vs bare Neon"
  }
}
