/**
 * Convex Serverless Persistence & HTTP Announce Normalization for `PLANE_3` Swarm Pylons
 * and Signed Cache-Affinity Gossip Hints (`meshSwarmPylons` + `meshCacheAffinities`).
 *
 * Strict Effect v4 (`0` `process.env`, `0` `Date.now()`, `0` `new Promise`, `0` raw `fetch`).
 */
import { Effect } from "effect"
import * as Schema from "effect/Schema"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type {
  FleetAtLevel,
  FleetModelFamily,
  FleetPylonSwarmCandidate,
  FleetSwarmMode,
  SignedCacheAffinityHint
} from "./inferenceUpstreamDispatch.ts"
import { projectPylonBeaconToSwarmCandidate } from "./nostrRelayPublisher.ts"

export const DEFAULT_SWARM_PYLON_TTL_MS = 300_000 as const

const HEX_64_RE = /^[0-9a-f]{64}$/i

const SignedNostrEventPayloadSchema = Schema.Struct({
  id: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  kind: Schema.Number,
  tags: Schema.Array(Schema.Array(Schema.String)),
  content: Schema.String,
  sig: Schema.String
})

export const MeshAnnouncePylonRequestSchema = Schema.Struct({
  beaconEvent: Schema.optional(SignedNostrEventPayloadSchema),
  pylonId: Schema.optional(Schema.String),
  hostId: Schema.optional(Schema.String),
  pylonPubkey: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  endpointUrl: Schema.optional(Schema.String),
  oaciKeysUrl: Schema.optional(Schema.String),
  oaciEnabled: Schema.optional(Schema.Boolean),
  oaciReady: Schema.optional(Schema.Boolean),
  token: Schema.optional(Schema.String),
  region: Schema.optional(Schema.String),
  healthy: Schema.optional(Schema.Boolean),
  atLevel: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  zdrCapable: Schema.optional(Schema.Boolean),
  pylonXpLevel: Schema.optional(Schema.Number),
  strikes: Schema.optional(Schema.Number),
  maxCtxTokens: Schema.optional(Schema.Number),
  productMask: Schema.optional(Schema.Number),
  swarmMode: Schema.optional(Schema.Literals(["S1_whole", "S2_split", "S3_moa"])),
  rttMs: Schema.optional(Schema.Number),
  estimatedTtftMs: Schema.optional(Schema.Number),
  modelMerkleRoot: Schema.optional(Schema.String),
  loraSha256: Schema.optional(Schema.NullOr(Schema.String)),
  warmLoras: Schema.optional(Schema.Array(Schema.String)),
  modelFamily: Schema.optional(
    Schema.Literals([
      "qwen4",
      "deepseek_v41",
      "deepseek_v41_maya",
      "deepseek_v41_uncensored",
      "inkling2_mini",
      "inkling2_mini_base",
      "muse_glimmer"
    ])
  ),
  supportsCompletions: Schema.optional(Schema.Boolean),
  supportsVision: Schema.optional(Schema.Boolean),
  supportsDynamicLora: Schema.optional(Schema.Boolean),
  activeSlots: Schema.optional(Schema.Number),
  maxSlots: Schema.optional(Schema.Number),
  inflightPrefillTokens: Schema.optional(Schema.Number),
  prefillTps: Schema.optional(Schema.Number),
  measuredTokPerSec: Schema.optional(Schema.Number),
  queueDepth: Schema.optional(Schema.Number),
  activeTierCounts: Schema.optional(
    Schema.Struct({
      local: Schema.optional(Schema.Number),
      trusted: Schema.optional(Schema.Number),
      mesh: Schema.optional(Schema.Number)
    })
  )
})
export type MeshAnnouncePylonRequest = typeof MeshAnnouncePylonRequestSchema.Type

export const MeshRecordCacheAffinityRequestSchema = Schema.Struct({
  peerId: Schema.String,
  prefixHashes: Schema.Array(Schema.String),
  seq: Schema.Number,
  issuedAtMs: Schema.Number,
  ttlMs: Schema.Number,
  signatureValid: Schema.optional(Schema.Boolean),
  signedEvent: Schema.optional(SignedNostrEventPayloadSchema)
})
export type MeshRecordCacheAffinityRequest = typeof MeshRecordCacheAffinityRequestSchema.Type

const normalizeAtLevel = (raw: number | string | undefined): FleetAtLevel => {
  if (raw === 4 || raw === "4" || raw === "tee" || raw === "tee-gpu" || raw === "tee-cloud") return 4
  if (raw === 3 || raw === "3" || raw === "measured-bare-metal" || raw === "bare-metal") return 3
  if (raw === 2 || raw === "2" || raw === "hardened-os") return 2
  return 1
}

export const normalizeAnnouncedSwarmPylon = (
  body: MeshAnnouncePylonRequest,
  nowMs: number,
  defaultModelMerkleRoot = "psionic-qwen4-v15-canonical"
):
  | { readonly ok: true; readonly candidate: FleetPylonSwarmCandidate; readonly beaconEventJson?: string | undefined }
  | { readonly ok: false; readonly message: string } => {
  if (body.beaconEvent !== undefined) {
    const ev = body.beaconEvent as unknown as SignedNostrEvent
    const projected = projectPylonBeaconToSwarmCandidate(ev, {
      nowMs,
      endpointOverride: body.endpointUrl,
      defaultModelMerkleRoot
    })
    if (projected === null) {
      return {
        ok: false,
        message: "Invalid, expired, or offline NIP-PYLON kind 30200 beacon event."
      }
    }
    const merged: FleetPylonSwarmCandidate = {
      ...projected,
      ...(body.oaciKeysUrl !== undefined ? { oaciKeysUrl: body.oaciKeysUrl } : {}),
      ...(body.oaciEnabled !== undefined ? { oaciEnabled: body.oaciEnabled } : {}),
      ...(body.loraSha256 !== undefined ? { loraSha256: body.loraSha256 } : {}),
      ...(body.rttMs !== undefined ? { rttMs: body.rttMs } : {}),
      ...(body.warmLoras !== undefined ? { warmLoras: body.warmLoras } : {})
    }
    return {
      ok: true,
      candidate: merged,
      beaconEventJson: JSON.stringify(ev)
    }
  }

  const pylonId = (body.pylonId ?? body.hostId ?? "").trim()
  const endpointUrl = (body.endpointUrl ?? "").trim()
  if (pylonId.length === 0 || endpointUrl.length === 0) {
    return {
      ok: false,
      message: "pylonId (or hostId) and endpointUrl (or signed beaconEvent) are required."
    }
  }

  const atLevel = normalizeAtLevel(body.atLevel)
  const zdrCapable = body.zdrCapable ?? (atLevel === 4)
  const rawPubkey = body.pylonPubkey?.trim().toLowerCase()
  const pylonPubkey = rawPubkey && HEX_64_RE.test(rawPubkey) ? rawPubkey : undefined
  const activeTierSum = body.activeTierCounts
    ? Math.max(0, Math.trunc(body.activeTierCounts.local ?? 0)) +
      Math.max(0, Math.trunc(body.activeTierCounts.trusted ?? 0)) +
      Math.max(0, Math.trunc(body.activeTierCounts.mesh ?? 0))
    : undefined
  const activeSlots = body.activeSlots ?? activeTierSum
  const prefillTps =
    body.prefillTps ??
    (body.measuredTokPerSec !== undefined && Number.isFinite(body.measuredTokPerSec)
      ? Math.max(100, Math.trunc(body.measuredTokPerSec * 8))
      : undefined)

  const candidate: FleetPylonSwarmCandidate = {
    pylonId,
    ...(pylonPubkey !== undefined ? { pylonPubkey } : {}),
    ...(body.label && body.label.trim().length > 0 ? { label: body.label.trim() } : {}),
    endpointUrl,
    ...(body.oaciKeysUrl && body.oaciKeysUrl.trim().length > 0
      ? { oaciKeysUrl: body.oaciKeysUrl.trim() }
      : {}),
    ...(body.oaciEnabled !== undefined || body.oaciReady !== undefined
      ? { oaciEnabled: Boolean(body.oaciEnabled ?? body.oaciReady) }
      : {}),
    ...(body.token && body.token.trim().length > 0 ? { token: body.token.trim() } : {}),
    region: body.region && body.region.trim().length > 0 ? body.region.trim() : "global",
    healthy: body.healthy ?? true,
    atLevel,
    zdrCapable,
    pylonXpLevel:
      body.pylonXpLevel !== undefined && Number.isFinite(body.pylonXpLevel)
        ? Math.max(1, Math.trunc(body.pylonXpLevel))
        : 1,
    strikes:
      body.strikes !== undefined && Number.isFinite(body.strikes)
        ? Math.max(0, Math.trunc(body.strikes))
        : 0,
    maxCtxTokens:
      body.maxCtxTokens !== undefined && Number.isFinite(body.maxCtxTokens) && body.maxCtxTokens > 0
        ? Math.trunc(body.maxCtxTokens)
        : 32_768,
    productMask:
      body.productMask !== undefined && Number.isFinite(body.productMask) && body.productMask > 0
        ? Math.trunc(body.productMask)
        : 1,
    ...(body.swarmMode !== undefined ? { swarmMode: body.swarmMode } : {}),
    ...(body.rttMs !== undefined && Number.isFinite(body.rttMs)
      ? { rttMs: Math.max(0, Math.trunc(body.rttMs)) }
      : {}),
    estimatedTtftMs:
      body.estimatedTtftMs !== undefined && Number.isFinite(body.estimatedTtftMs)
        ? Math.max(1, Math.trunc(body.estimatedTtftMs))
        : 220,
    modelMerkleRoot:
      body.modelMerkleRoot && body.modelMerkleRoot.trim().length > 0
        ? body.modelMerkleRoot.trim()
        : defaultModelMerkleRoot,
    ...(body.loraSha256 !== undefined ? { loraSha256: body.loraSha256 } : {}),
    ...(body.warmLoras !== undefined ? { warmLoras: [...body.warmLoras] } : {}),
    ...(body.modelFamily !== undefined ? { modelFamily: body.modelFamily } : {}),
    ...(body.supportsCompletions !== undefined
      ? { supportsCompletions: body.supportsCompletions }
      : {}),
    ...(body.supportsVision !== undefined ? { supportsVision: body.supportsVision } : {}),
    ...(body.supportsDynamicLora !== undefined
      ? { supportsDynamicLora: body.supportsDynamicLora }
      : {}),
    ...(activeSlots !== undefined ? { activeSlots: Math.max(0, Math.trunc(activeSlots)) } : {}),
    ...(body.maxSlots !== undefined ? { maxSlots: Math.max(1, Math.trunc(body.maxSlots)) } : {}),
    ...(body.inflightPrefillTokens !== undefined
      ? { inflightPrefillTokens: Math.max(0, Math.trunc(body.inflightPrefillTokens)) }
      : {}),
    ...(prefillTps !== undefined ? { prefillTps } : {}),
    ...(body.queueDepth !== undefined ? { queueDepth: Math.max(0, Math.trunc(body.queueDepth)) } : {})
  }

  return { ok: true, candidate }
}

export const normalizeCacheAffinityHint = (
  body: MeshRecordCacheAffinityRequest
): SignedCacheAffinityHint => {
  let signatureValid = body.signatureValid ?? true
  if (body.signedEvent !== undefined) {
    signatureValid = verifyNostrEvent(body.signedEvent as unknown as SignedNostrEvent).ok
  }
  return {
    peerId: body.peerId.trim(),
    prefixHashes: [...body.prefixHashes],
    seq: Math.trunc(body.seq),
    issuedAtMs: Math.trunc(body.issuedAtMs),
    ttlMs: Math.trunc(body.ttlMs),
    signatureValid
  }
}

export interface ConvexSwarmPylonDoc {
  readonly pylonId: string
  readonly ownerAccountId?: string | undefined
  readonly pylonPubkey?: string | undefined
  readonly label?: string | undefined
  readonly endpointUrl: string
  readonly oaciKeysUrl?: string | undefined
  readonly oaciEnabled?: boolean | undefined
  readonly token?: string | undefined
  readonly region: string
  readonly healthy: boolean
  readonly atLevel: FleetAtLevel
  readonly zdrCapable: boolean
  readonly pylonXpLevel: number
  readonly strikes: number
  readonly maxCtxTokens: number
  readonly productMask: number
  readonly swarmMode?: FleetSwarmMode | undefined
  readonly rttMs?: number | undefined
  readonly estimatedTtftMs: number
  readonly modelMerkleRoot: string
  readonly loraSha256?: string | null | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: FleetModelFamily | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly inflightPrefillTokens?: number | undefined
  readonly prefillTps?: number | undefined
  readonly queueDepth?: number | undefined
  readonly updatedAtMs: number
  readonly expiresAtMs: number
}

interface ConvexCacheAffinityDoc {
  readonly peerId: string
  readonly prefixHashes: ReadonlyArray<string>
  readonly seq: number
  readonly issuedAtMs: number
  readonly ttlMs: number
  readonly signatureValid: boolean
}

export const convexDocToSwarmCandidate = (
  doc: ConvexSwarmPylonDoc,
  affinity: ConvexCacheAffinityDoc | null
): FleetPylonSwarmCandidate => ({
  pylonId: doc.pylonId,
  ...(doc.pylonPubkey !== undefined ? { pylonPubkey: doc.pylonPubkey } : {}),
  ...(doc.label !== undefined ? { label: doc.label } : {}),
  endpointUrl: doc.endpointUrl,
  ...(doc.oaciKeysUrl !== undefined ? { oaciKeysUrl: doc.oaciKeysUrl } : {}),
  ...(doc.oaciEnabled !== undefined ? { oaciEnabled: doc.oaciEnabled } : {}),
  ...(doc.token !== undefined ? { token: doc.token } : {}),
  region: doc.region,
  healthy: doc.healthy,
  atLevel: doc.atLevel,
  zdrCapable: doc.zdrCapable,
  pylonXpLevel: doc.pylonXpLevel,
  strikes: doc.strikes,
  maxCtxTokens: doc.maxCtxTokens,
  productMask: doc.productMask,
  ...(doc.swarmMode !== undefined ? { swarmMode: doc.swarmMode } : {}),
  ...(doc.rttMs !== undefined ? { rttMs: doc.rttMs } : {}),
  estimatedTtftMs: doc.estimatedTtftMs,
  modelMerkleRoot: doc.modelMerkleRoot,
  ...(doc.loraSha256 !== undefined ? { loraSha256: doc.loraSha256 } : {}),
  ...(doc.warmLoras !== undefined ? { warmLoras: doc.warmLoras } : {}),
  ...(doc.modelFamily !== undefined ? { modelFamily: doc.modelFamily } : {}),
  ...(doc.supportsCompletions !== undefined ? { supportsCompletions: doc.supportsCompletions } : {}),
  ...(doc.supportsVision !== undefined ? { supportsVision: doc.supportsVision } : {}),
  ...(doc.supportsDynamicLora !== undefined ? { supportsDynamicLora: doc.supportsDynamicLora } : {}),
  ...(affinity !== null
    ? {
        signedCacheAffinity: {
          peerId: affinity.peerId,
          prefixHashes: affinity.prefixHashes,
          seq: affinity.seq,
          issuedAtMs: affinity.issuedAtMs,
          ttlMs: affinity.ttlMs,
          signatureValid: affinity.signatureValid
        }
      }
    : {}),
  ...(doc.activeSlots !== undefined ? { activeSlots: doc.activeSlots } : {}),
  ...(doc.maxSlots !== undefined ? { maxSlots: doc.maxSlots } : {}),
  ...(doc.inflightPrefillTokens !== undefined
    ? { inflightPrefillTokens: doc.inflightPrefillTokens }
    : {}),
  ...(doc.prefillTps !== undefined ? { prefillTps: doc.prefillTps } : {}),
  ...(doc.queueDepth !== undefined ? { queueDepth: doc.queueDepth } : {})
})

export const upsertSwarmPylonInConvex = (
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  pylon: FleetPylonSwarmCandidate,
  nowMs: number,
  opts?: { readonly ownerAccountId?: string | undefined; readonly beaconEventJson?: string | undefined }
): Effect.Effect<ConvexSwarmPylonDoc | null> =>
  convex
    .mutation<ConvexSwarmPylonDoc>("mesh:upsertSwarmPylonInternal", {
      pylonId: pylon.pylonId,
      ...(opts?.ownerAccountId !== undefined ? { ownerAccountId: opts.ownerAccountId } : {}),
      ...(pylon.pylonPubkey !== undefined ? { pylonPubkey: pylon.pylonPubkey } : {}),
      ...(pylon.label !== undefined ? { label: pylon.label } : {}),
      endpointUrl: pylon.endpointUrl,
      ...(pylon.oaciKeysUrl !== undefined ? { oaciKeysUrl: pylon.oaciKeysUrl } : {}),
      ...(pylon.oaciEnabled !== undefined ? { oaciEnabled: pylon.oaciEnabled } : {}),
      ...(pylon.token !== undefined ? { token: pylon.token } : {}),
      region: pylon.region,
      healthy: pylon.healthy,
      atLevel: pylon.atLevel,
      zdrCapable: pylon.zdrCapable,
      pylonXpLevel: pylon.pylonXpLevel,
      strikes: pylon.strikes,
      maxCtxTokens: pylon.maxCtxTokens,
      productMask: pylon.productMask,
      ...(pylon.swarmMode !== undefined ? { swarmMode: pylon.swarmMode } : {}),
      ...(pylon.rttMs !== undefined ? { rttMs: pylon.rttMs } : {}),
      estimatedTtftMs: pylon.estimatedTtftMs,
      modelMerkleRoot: pylon.modelMerkleRoot,
      ...(pylon.loraSha256 !== undefined ? { loraSha256: pylon.loraSha256 } : {}),
      ...(pylon.warmLoras !== undefined ? { warmLoras: [...pylon.warmLoras] } : {}),
      ...(pylon.modelFamily !== undefined ? { modelFamily: pylon.modelFamily } : {}),
      ...(pylon.supportsCompletions !== undefined
        ? { supportsCompletions: pylon.supportsCompletions }
        : {}),
      ...(pylon.supportsVision !== undefined ? { supportsVision: pylon.supportsVision } : {}),
      ...(pylon.supportsDynamicLora !== undefined
        ? { supportsDynamicLora: pylon.supportsDynamicLora }
        : {}),
      ...(pylon.activeSlots !== undefined ? { activeSlots: pylon.activeSlots } : {}),
      ...(pylon.maxSlots !== undefined ? { maxSlots: pylon.maxSlots } : {}),
      ...(pylon.inflightPrefillTokens !== undefined
        ? { inflightPrefillTokens: pylon.inflightPrefillTokens }
        : {}),
      ...(pylon.prefillTps !== undefined ? { prefillTps: pylon.prefillTps } : {}),
      ...(pylon.queueDepth !== undefined ? { queueDepth: pylon.queueDepth } : {}),
      ...(opts?.beaconEventJson !== undefined ? { beaconEventJson: opts.beaconEventJson } : {}),
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + DEFAULT_SWARM_PYLON_TTL_MS
    })
    .pipe(Effect.orElseSucceed(() => null))

export const removeSwarmPylonInConvex = (
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  pylonId: string,
  callerAccountId?: string
): Effect.Effect<{ readonly ok: boolean; readonly removed: boolean; readonly code?: string | undefined }> =>
  convex
    .mutation<{ readonly ok: boolean; readonly removed: boolean; readonly code?: string | undefined }>(
      "mesh:removeSwarmPylonInternal",
      {
        pylonId,
        ...(callerAccountId !== undefined ? { callerAccountId } : {})
      }
    )
    .pipe(Effect.orElseSucceed(() => ({ ok: true, removed: false })))

export const recordSwarmCacheAffinityInConvex = (
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  hint: SignedCacheAffinityHint,
  nowMs: number
): Effect.Effect<boolean> =>
  convex
    .mutation<{ readonly accepted: boolean }>("mesh:recordSwarmCacheAffinityInternal", {
      peerId: hint.peerId,
      prefixHashes: [...hint.prefixHashes],
      seq: hint.seq,
      issuedAtMs: hint.issuedAtMs,
      ttlMs: hint.ttlMs,
      signatureValid: hint.signatureValid,
      nowMs
    })
    .pipe(
      Effect.map((r) => r.accepted),
      Effect.orElseSucceed(() => false)
    )

export const listActiveSwarmPylonsFromConvex = (
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  nowMs: number
): Effect.Effect<
  ReadonlyArray<{
    readonly candidate: FleetPylonSwarmCandidate
    readonly ownerAccountId?: string | undefined
  }>
> =>
  convex
    .query<
      ReadonlyArray<{
        readonly pylon: ConvexSwarmPylonDoc
        readonly affinity: ConvexCacheAffinityDoc | null
      }>
    >("mesh:listActiveSwarmPylonsInternal", { nowMs })
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          candidate: convexDocToSwarmCandidate(row.pylon, row.affinity),
          ...(row.pylon.ownerAccountId !== undefined
            ? { ownerAccountId: row.pylon.ownerAccountId }
            : {})
        }))
      ),
      Effect.orElseSucceed(() => [])
    )
