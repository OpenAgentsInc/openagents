/**
 * Zeratul v0 Content-Addressed Stack Pinning (`zeratul.stack.v1`).
 *
 * Records the active System One Zealot trunk SHA-256, mounted `ZCT1` v2 cartridge IDs + SHAs,
 * base System One.5 executor (`PQ4A` variant + surgical LoRA SHA + `DFlash2` status), and
 * graceful degradation state for reproducible attribution and Ironwood training replay.
 *
 * Pure local core — zero cloud URLs or external provider literals.
 */
import crypto from "node:crypto"
import * as Schema from "effect/Schema"
import {
  QWEN4_DFLASH2_COMPANION,
  QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH,
  QWEN4_PQ4A_PENTASOUP_V44_LORA_SHA256,
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_CARTRIDGES_V2_COMPANIONS,
  ZEALOT_GATE_96M_Q8_V1_VARIANT
} from "../../sidecars/catalog.ts"
import type { ZeratulZealotDiskInspection } from "../../sidecars/zeratulZealotStack.ts"

export const ZERATUL_STACK_PIN_SCHEMA_ID = "zeratul.stack.v1" as const
export const ZERATUL_PROMOTED_LORA_REL_PATH = QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH
export const ZERATUL_PROMOTED_LORA_SHA256 = QWEN4_PQ4A_PENTASOUP_V44_LORA_SHA256
export const ZERATUL_PROMOTED_DFLASH2_SHA256 = QWEN4_DFLASH2_COMPANION.sha256

export const ZeratulDegradationState = Schema.Literals([
  "full",
  "zealot-gate-only",
  "downloading",
  "layer1-fallback"
])
export type ZeratulDegradationState = typeof ZeratulDegradationState.Type

export const ZeratulCartridgePin = Schema.Struct({
  id: Schema.NonEmptyString,
  fileName: Schema.NonEmptyString,
  sha256: Schema.String,
  bytes: Schema.Int,
  mounted: Schema.Boolean
})
export interface ZeratulCartridgePin extends Schema.Schema.Type<typeof ZeratulCartridgePin> {}

export const ZeratulExecutorPin = Schema.Struct({
  modelId: Schema.NonEmptyString,
  variantId: Schema.String,
  loraSha256: Schema.optional(Schema.String),
  dflashReady: Schema.Boolean,
  dflashSha256: Schema.optional(Schema.String),
  backend: Schema.optional(Schema.String)
})
export interface ZeratulExecutorPin extends Schema.Schema.Type<typeof ZeratulExecutorPin> {}

export const ZeratulStackPin = Schema.Struct({
  schema: Schema.Literal(ZERATUL_STACK_PIN_SCHEMA_ID),
  trunkModelId: Schema.NonEmptyString,
  trunkSha256: Schema.String,
  tokenizerSha256: Schema.String,
  cartridges: Schema.Array(ZeratulCartridgePin),
  executor: ZeratulExecutorPin,
  degradationState: ZeratulDegradationState,
  pinnedAt: Schema.String
})
export interface ZeratulStackPin extends Schema.Schema.Type<typeof ZeratulStackPin> {}

export function verifyArtifactBytesSha256(
  bytes: Uint8Array | Buffer,
  expectedSha256: string
): { readonly ok: boolean; readonly actualSha256: string } {
  const actualSha256 = crypto.createHash("sha256").update(bytes).digest("hex")
  return {
    ok: actualSha256.toLowerCase() === expectedSha256.trim().toLowerCase(),
    actualSha256
  }
}

export interface BuildZeratulStackPinInput {
  readonly disk?: ZeratulZealotDiskInspection | undefined
  readonly serverLive?: boolean | undefined
  readonly cartridgeEndpointLive?: boolean | undefined
  readonly downloadInFlight?: boolean | undefined
  readonly executor?:
    | {
        readonly modelId?: string | undefined
        readonly variantId?: string | undefined
        readonly loraSha256?: string | undefined
        readonly dflashReady?: boolean | undefined
        readonly dflashSha256?: string | undefined
        readonly backend?: string | undefined
      }
    | undefined
  readonly nowIso?: string | undefined
}

export function buildZeratulStackPin(input: BuildZeratulStackPinInput = {}): ZeratulStackPin {
  const disk = input.disk
  const diskCarts = disk?.cartridges ?? []
  const v2Ids = new Set(ZEALOT_CARTRIDGES_V2_COMPANIONS.map((s) => s.id))
  const hasPromotedV3Carts = diskCarts.length > 0 && diskCarts.some((c) => !v2Ids.has(c.id))
  const diskById = new Map(diskCarts.map((c) => [c.id, c]))

  const cartridges: Array<ZeratulCartridgePin> = hasPromotedV3Carts
    ? diskCarts.map((c) => ({
        id: c.id,
        fileName: c.fileName,
        sha256: c.sha256,
        bytes: c.bytes,
        mounted: Boolean(c.verified && (input.serverLive ?? false))
      }))
    : ZEALOT_CARTRIDGES_V2_COMPANIONS.map((spec) => {
        const found = diskById.get(spec.id)
        return {
          id: spec.id,
          fileName: spec.fileName,
          sha256: found?.sha256 ?? spec.sha256,
          bytes: found?.bytes ?? spec.expectedBytes,
          mounted: Boolean(found?.verified && (input.serverLive ?? false))
        }
      })

  const allVerifiedOnDisk = disk?.allArtifactsReady ?? false
  const serverLive = input.serverLive ?? false

  const degradationState: ZeratulDegradationState =
    serverLive && allVerifiedOnDisk
      ? "full"
      : serverLive
        ? "zealot-gate-only"
        : input.downloadInFlight
          ? "downloading"
          : "layer1-fallback"

  return {
    schema: ZERATUL_STACK_PIN_SCHEMA_ID,
    trunkModelId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
    trunkSha256: disk?.trunkSha256 ?? ZEALOT_GATE_96M_Q8_V1_VARIANT.sha256,
    tokenizerSha256: disk?.tokenizerSha256 ?? ZEALOT_BPE_32K_COMPANION.sha256,
    cartridges,
    executor: {
      modelId: input.executor?.modelId ?? "local/pq4a",
      variantId: input.executor?.variantId ?? "qwen4-35b-a3b",
      ...(input.executor?.loraSha256 !== undefined
        ? { loraSha256: input.executor.loraSha256 }
        : {}),
      dflashReady: input.executor?.dflashReady ?? false,
      ...(input.executor?.dflashSha256 !== undefined
        ? { dflashSha256: input.executor.dflashSha256 }
        : input.executor?.dflashReady === true
          ? { dflashSha256: ZERATUL_PROMOTED_DFLASH2_SHA256 }
          : {}),
      ...(input.executor?.backend !== undefined ? { backend: input.executor.backend } : {})
    },
    degradationState,
    pinnedAt: input.nowIso ?? new Date().toISOString()
  }
}
