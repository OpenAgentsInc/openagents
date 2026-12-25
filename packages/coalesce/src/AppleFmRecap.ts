/**
 * Optional In-Process Apple `FoundationModels` Recap Service (`#15055`, `SPEC.md` §2.3.B).
 *
 * Enforces the `#authority` `apple-fm-inproc.coax` non-gate law:
 *   - Strictly admits `op: "generate"` (bounded thread/status recaps `<= 256` tokens) and
 *     `op: "availability"`.
 *   - Hard-rejects (`non_gate_law_violation`) any safety gate, approval gate, routing,
 *     classification, or calibration request — those belong exclusively to deterministic
 *     Layer-1 `#authority` Coax + calibrated `FeZealotQ8`.
 */
import { Context, Effect, Layer, Schema } from "effect"

export const APPLE_FM_INPROC_SCHEMA_V1 = "oa.psionic.apple-fm-inproc.v1" as const
export const APPLE_FM_MAX_PROMPT_BYTES = 16_384 as const
export const APPLE_FM_DEFAULT_TOKENS = 96 as const
export const APPLE_FM_MAX_TOKENS = 256 as const

export const AppleFmAdmittedOp = Schema.Literals(["generate", "availability"])
export type AppleFmAdmittedOp = typeof AppleFmAdmittedOp.Type

export const AppleFmRecapErrorCode = Schema.Literals([
  "non_gate_law_violation",
  "invalid_prompt",
  "thermal_throttled",
  "unavailable",
  "bridge_failed"
])
export type AppleFmRecapErrorCode = typeof AppleFmRecapErrorCode.Type

export class AppleFmRecapError extends Schema.TaggedError<AppleFmRecapError>()(
  "AppleFmRecapError",
  {
    code: AppleFmRecapErrorCode,
    message: Schema.String,
    op: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface AppleFmRecapRequest {
  readonly op?: string | undefined
  readonly kind?: string | undefined
  readonly instructions?: string | undefined
  readonly prompt?: string | undefined
  readonly text?: string | undefined
  readonly maxTokens?: number | undefined
  readonly thermalState?: number | undefined
}

export interface AppleFmRecapResult {
  readonly schema: typeof APPLE_FM_INPROC_SCHEMA_V1
  readonly ok: true
  readonly source: "foundation_models" | "extractive_fallback"
  readonly recap: string
  readonly maxTokens: number
}

export const ADMITTED_APPLE_FM_RECAP_KINDS = [
  "",
  "recap",
  "thread_recap",
  "status_recap",
  "diff_recap",
  "notification_digest",
  "handoff_summary"
] as const

const ADMITTED_RECAP_KIND_SET: ReadonlySet<string> = new Set(ADMITTED_APPLE_FM_RECAP_KINDS)

export function isAdmittedAppleFmRecapKind(kind?: string | undefined): boolean {
  if (kind === undefined) return true
  if (typeof kind !== "string") return false
  return ADMITTED_RECAP_KIND_SET.has(kind.trim().toLowerCase())
}

export function clampAppleFmRecapTokens(requestedTokens?: number | undefined): number {
  if (requestedTokens === undefined || !Number.isFinite(requestedTokens) || requestedTokens <= 0) {
    return APPLE_FM_DEFAULT_TOKENS
  }
  return Math.min(APPLE_FM_MAX_TOKENS, Math.trunc(requestedTokens))
}

/**
 * Pure `#authority`-equivalent validator mirroring `afmi_admit_recap_request`
 * (`vendor/psionic/psionic/lib/apple-fm-inproc.coax`).
 */
export function admitAppleFmRecapRequest(req: AppleFmRecapRequest): boolean {
  if (typeof req !== "object" || req === null) return false
  const op = req.op ?? "generate"
  if (op !== "generate" && op !== "availability") {
    return false
  }
  if (!isAdmittedAppleFmRecapKind(req.kind)) {
    return false
  }
  const thermal = req.thermalState ?? 0
  if (!Number.isInteger(thermal) || thermal < 0 || thermal >= 2) {
    return false
  }
  if (op === "availability") {
    const body = req.prompt ?? req.text ?? ""
    return body.length === 0
  }
  const body = (req.prompt ?? req.text ?? "").trim()
  if (body.length === 0) return false
  const utf8Len = new TextEncoder().encode(body).byteLength
  return utf8Len > 0 && utf8Len <= APPLE_FM_MAX_PROMPT_BYTES
}

export function buildExtractiveFallbackRecap(text: string, maxChars = 180): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(16, maxChars - 1)).trimEnd()}…`
}

export interface AppleFmRecapApi {
  readonly isAvailable: Effect.Effect<boolean, AppleFmRecapError>
  readonly runRecap: (req: AppleFmRecapRequest) => Effect.Effect<AppleFmRecapResult, AppleFmRecapError>
}

export class AppleFmRecap extends Context.Service<AppleFmRecap, AppleFmRecapApi>()(
  "@openagentsinc/coalesce/AppleFmRecap"
) {}

export interface MakeAppleFmRecapLayerOptions {
  readonly available?: boolean | undefined
  readonly getThermalState?: (() => number) | undefined
  readonly nativeGenerate?: ((params: {
    readonly instructions: string
    readonly prompt: string
    readonly maxTokens: number
  }) => Promise<string>) | undefined
  readonly allowExtractiveFallback?: boolean | undefined
}

export function makeAppleFmRecapLayer(
  options: MakeAppleFmRecapLayerOptions = {}
): Layer.Layer<AppleFmRecap> {
  const available = options.available ?? false
  const allowFallback = options.allowExtractiveFallback ?? true

  return Layer.succeed(
    AppleFmRecap,
    AppleFmRecap.of({
      isAvailable: Effect.sync(() => {
        const thermal = options.getThermalState ? options.getThermalState() : 0
        return available && thermal >= 0 && thermal < 2
      }),
      runRecap: Effect.fn("AppleFmRecap.runRecap")(function* (req: AppleFmRecapRequest) {
        const op = req.op ?? "generate"
        if (op !== "generate") {
          return yield* new AppleFmRecapError({
            code: "non_gate_law_violation",
            op,
            message: `AppleFmRecap strictly forbids op="${op}"; only op="generate" recaps are admitted.`
          })
        }
        if (!isAdmittedAppleFmRecapKind(req.kind)) {
          return yield* new AppleFmRecapError({
            code: "non_gate_law_violation",
            op,
            message: `AppleFmRecap strictly forbids kind="${String(req.kind)}"; only positive recap kinds are admitted.`
          })
        }
        const thermal = req.thermalState ?? (options.getThermalState ? options.getThermalState() : 0)
        if (!Number.isInteger(thermal) || thermal < 0 || thermal >= 2) {
          return yield* new AppleFmRecapError({
            code: "thermal_throttled",
            op,
            message: `AppleFmRecap paused at thermalState=${String(thermal)}.`
          })
        }
        if (!admitAppleFmRecapRequest({ ...req, op, thermalState: thermal })) {
          return yield* new AppleFmRecapError({
            code: "invalid_prompt",
            op,
            message: `AppleFmRecap prompt must be 1..${APPLE_FM_MAX_PROMPT_BYTES} UTF-8 bytes.`
          })
        }

        const prompt = (req.prompt ?? req.text ?? "").trim()
        const maxTokens = clampAppleFmRecapTokens(req.maxTokens)
        const instructions =
          req.instructions?.trim() ||
          "Summarize the coding thread concisely in one short plain sentence."

        if (available && options.nativeGenerate) {
          const generated = yield* Effect.tryPromise({
            try: () => options.nativeGenerate!({ instructions, prompt, maxTokens }),
            catch: (cause) =>
              new AppleFmRecapError({
                code: "bridge_failed",
                op,
                message: "Native Apple FoundationModels generation failed.",
                cause
              })
          })
          return {
            schema: APPLE_FM_INPROC_SCHEMA_V1,
            ok: true,
            source: "foundation_models",
            recap: generated.trim(),
            maxTokens
          } satisfies AppleFmRecapResult
        }

        if (!allowFallback) {
          return yield* new AppleFmRecapError({
            code: "unavailable",
            op,
            message: "Apple FoundationModels is unavailable on this device."
          })
        }

        return {
          schema: APPLE_FM_INPROC_SCHEMA_V1,
          ok: true,
          source: "extractive_fallback",
          recap: buildExtractiveFallbackRecap(prompt),
          maxTokens
        } satisfies AppleFmRecapResult
      })
    })
  )
}

export const AppleFmRecapTestLayer = makeAppleFmRecapLayer({
  available: true,
  nativeGenerate: async ({ prompt }) => buildExtractiveFallbackRecap(prompt, 120)
})
