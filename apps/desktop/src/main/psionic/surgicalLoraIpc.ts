// Firm reason: 6 (Desktop IPC handler & validator for behavioral-surgery-v1 verified --lora hot-swap, inspection, and clearing #14548 / #14597).
import { Option, Schema } from "effect"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import {
  parseSurgeryAdapterManifest,
  type SurgeryScorecardDisplaySummary
} from "@openagentsinc/shared/behavioral-surgery.ts"
import type { DesktopPrefs } from "../storage.ts"
import type { Qwen4LocalSupervisor, Qwen4SurgicalLoraVerificationInput } from "./qwen4-local.ts"

const SetSurgicalLoraEnvelopeSchema = Schema.Struct({
  spec: Schema.NullOr(
    Schema.Struct({
      adapterPath: Schema.String,
      manifest: Schema.Unknown,
      baseModelSha256: Schema.String,
      observedAdapterSha256: Schema.optional(Schema.NullOr(Schema.String))
    })
  ),
  ensureRunning: Schema.optional(Schema.Boolean),
  fallbackRestart: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Finite)
})

const decodeSurgicalLoraEnvelopeOption = Schema.decodeUnknownOption(SetSurgicalLoraEnvelopeSchema)

export interface ValidatedSurgicalLoraIpcParams {
  readonly spec: Qwen4SurgicalLoraVerificationInput | null
  readonly ensureRunning?: boolean | undefined
  readonly fallbackRestart?: boolean | undefined
  readonly timeoutMs?: number | undefined
}

export const validateLocalModelSetSurgicalLoraParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: ValidatedSurgicalLoraIpcParams }
  | { readonly ok: false; readonly error: string } => {
  const decodedOpt = decodeSurgicalLoraEnvelopeOption(raw)
  if (Option.isNone(decodedOpt)) {
    return {
      ok: false,
      error: "Invalid localModelSetSurgicalLora payload (expected { spec: null | { adapterPath, manifest, baseModelSha256 } })."
    }
  }
  const env = decodedOpt.value
  if (env.spec === null) {
    return {
      ok: true,
      value: {
        spec: null,
        ...(env.ensureRunning !== undefined ? { ensureRunning: env.ensureRunning } : {}),
        ...(env.fallbackRestart !== undefined ? { fallbackRestart: env.fallbackRestart } : {}),
        ...(env.timeoutMs !== undefined ? { timeoutMs: env.timeoutMs } : {})
      }
    }
  }
  const adapterPath = env.spec.adapterPath.trim()
  if (adapterPath.length === 0) {
    return { ok: false, error: "spec.adapterPath must be a non-empty file path." }
  }
  const parsedManifest = parseSurgeryAdapterManifest(env.spec.manifest)
  if (!parsedManifest.ok) {
    return { ok: false, error: parsedManifest.error }
  }
  return {
    ok: true,
    value: {
      spec: {
        adapterPath,
        manifest: parsedManifest.value,
        baseModelSha256: env.spec.baseModelSha256.trim(),
        ...(env.spec.observedAdapterSha256 !== undefined
          ? { observedAdapterSha256: env.spec.observedAdapterSha256 }
          : {})
      },
      ...(env.ensureRunning !== undefined ? { ensureRunning: env.ensureRunning } : {}),
      ...(env.fallbackRestart !== undefined ? { fallbackRestart: env.fallbackRestart } : {}),
      ...(env.timeoutMs !== undefined ? { timeoutMs: env.timeoutMs } : {})
    }
  }
}

export interface HandleSurgicalLoraIpcContext {
  readonly method: string
  readonly params: Readonly<Record<string, unknown>>
  readonly qwen4Local?: Qwen4LocalSupervisor | undefined
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly broadcastPrefs?: ((prefs: DesktopPrefs) => void) | undefined
  readonly buildEnrichedSnapshot: () => LocalModelSnapshot
  readonly broadcastNow: () => void
}

export interface SurgicalLoraStatusResponse {
  readonly [key: string]: unknown
  readonly ok: boolean
  readonly activeLoraPath: string | null
  readonly activeSurgicalScorecard: SurgeryScorecardDisplaySummary | null
  readonly baseModelPath: string | null
  readonly snapshot: LocalModelSnapshot
  readonly prefs?: DesktopPrefs | undefined
  readonly error?: string | null | undefined
}

export const tryHandleSurgicalLoraIpc = async (
  ctx: HandleSurgicalLoraIpcContext
): Promise<SurgicalLoraStatusResponse | null> => {
  if (ctx.method === "localModelGetSurgicalLora") {
    const snapshot = ctx.buildEnrichedSnapshot()
    const srv = ctx.qwen4Local?.getServerSnapshot()
    const resolved = ctx.qwen4Local?.resolvePaths()
    return {
      ok: true,
      activeLoraPath: srv?.activeLoraPath ?? null,
      activeSurgicalScorecard: srv?.activeSurgicalScorecard ?? null,
      baseModelPath: resolved?.modelPath ?? null,
      snapshot
    }
  }

  if (ctx.method === "localModelSetSurgicalLora") {
    const validated = validateLocalModelSetSurgicalLoraParams(ctx.params)
    if (!validated.ok) {
      return {
        ok: false,
        activeLoraPath: ctx.qwen4Local?.getServerSnapshot().activeLoraPath ?? null,
        activeSurgicalScorecard: ctx.qwen4Local?.getActiveSurgicalScorecard() ?? null,
        baseModelPath: ctx.qwen4Local?.resolvePaths().modelPath ?? null,
        snapshot: ctx.buildEnrichedSnapshot(),
        error: validated.error
      }
    }

    if (!ctx.qwen4Local) {
      return {
        ok: false,
        activeLoraPath: null,
        activeSurgicalScorecard: null,
        baseModelPath: null,
        snapshot: ctx.buildEnrichedSnapshot(),
        error: "Local Qwen4 supervisor is not configured."
      }
    }

    const res = await ctx.qwen4Local.setVerifiedSurgicalLora(validated.value.spec, {
      ensureRunning: validated.value.ensureRunning,
      fallbackRestart: validated.value.fallbackRestart !== false,
      timeoutMs: validated.value.timeoutMs
    })

    let nextPrefs: DesktopPrefs | undefined
    if (res.ok) {
      const prevPrefs = ctx.getPrefs()
      const prevQ4 = prevPrefs.localModelConfigs["qwen4-35b-a3b"] ?? {}
      nextPrefs = ctx.savePrefs({
        localModelConfigs: {
          ...prevPrefs.localModelConfigs,
          "qwen4-35b-a3b": {
            ...prevQ4,
            activeLoraId: res.activeLoraPath
          }
        }
      })
      ctx.broadcastPrefs?.(nextPrefs)
    }

    const snapshot = ctx.buildEnrichedSnapshot()
    ctx.broadcastNow()
    return {
      ok: res.ok,
      activeLoraPath: res.activeLoraPath,
      activeSurgicalScorecard: res.scorecard ?? null,
      baseModelPath: ctx.qwen4Local.resolvePaths().modelPath,
      snapshot,
      ...(nextPrefs !== undefined ? { prefs: nextPrefs } : {}),
      error: res.error
    }
  }

  return null
}
