/**
 * Playground Checkpoint Registry (`ckpt:<id>`), Inkling / Multi-Model Catalog,
 * Free-Tier Rate Limiter (`inkling-2-mini-64k`), and Exa `web_search` Gateway Helper
 * (`PI-07` — Unified Psionic Inkling & Qwen Serving Specification).
 *
 * Zero un-deployed Convex schema drift: stock OpenAgents checkpoints + org-scoped
 * runtime registrations + optional live projection from `CompanyAlignmentLoraService`
 * and `BehavioralSurgeryMarketplaceService`.
 */
import crypto from "node:crypto"
import { type DbApi } from "@openagentsinc/server-core/server"
import { Clock, Config, ConfigProvider, Context, Effect, Layer } from "effect"
import { EXA_DEFAULT_BASE_URL } from "@openagentsinc/shared/web-reader.ts"
import { playgroundCheckpointsTable } from "../db/index.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "../domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import {
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_INKLING_BASE_MAX_CTX_TOKENS,
  type FleetModelFamily
} from "./inferenceUpstreamDispatch.ts"

export const INKLING_2_MINI_64K_MODEL_ID = "inkling-2-mini-64k" as const
export const INKLING_2_MINI_MODEL_ID = "inkling-2-mini" as const
export const INKLING_2_MINI_BASE_MODEL_ID = "inkling-2-mini-base" as const

export const INKLING_64K_MAX_CTX_TOKENS = 65_536
export const INKLING_64K_MAX_OUTPUT_TOKENS = 8_192
export const DEFAULT_FREE_TIER_MAX_REQUESTS_PER_WINDOW = 30
export const DEFAULT_FREE_TIER_WINDOW_MS = 60_000
export const EXA_SEARCH_TIMEOUT_MS = 12_000

export type PlaygroundCheckpointMode = "chat" | "completions"
export type PlaygroundCheckpointQuarantineStatus = "verified" | "quarantined" | "pending"

export interface PlaygroundCheckpointRecord {
  readonly id: string
  readonly orgId: string
  readonly name: string
  readonly description?: string | undefined
  readonly baseModel: string
  readonly modelFamily: FleetModelFamily
  readonly mode: PlaygroundCheckpointMode
  readonly rank: number
  readonly gcsUri: string
  readonly sha256: string
  readonly manifestSig?: string | undefined
  readonly quarantineStatus: PlaygroundCheckpointQuarantineStatus
  readonly source: "stock" | "org_registered" | "company_alignment" | "surgery_marketplace"
  readonly createdAt: number
}

export interface RegisterPlaygroundCheckpointInput {
  readonly id?: string | undefined
  readonly name: string
  readonly description?: string | undefined
  readonly baseModel: string
  readonly mode?: PlaygroundCheckpointMode | undefined
  readonly rank?: number | undefined
  readonly gcsUri: string
  readonly sha256: string
  readonly manifestSig?: string | undefined
  readonly quarantineStatus?: PlaygroundCheckpointQuarantineStatus | undefined
}

export type RegisterCheckpointResult =
  | { readonly ok: true; readonly checkpoint: PlaygroundCheckpointRecord }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }

export const STOCK_PLAYGROUND_CHECKPOINTS: ReadonlyArray<PlaygroundCheckpointRecord> = [
  {
    id: "ckpt:qwen4-v15-abliterated",
    orgId: "stock",
    name: "Qwen4-35B-A3B v15 Abliterated",
    description: "Surgical multi-turn coding & tool-use LoRA verified on Confidential H100/G4.",
    baseModel: "pq4a",
    modelFamily: "qwen4",
    mode: "chat",
    rank: 32,
    gcsUri: "gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/v15-abliterated/adapter_model.safetensors",
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    quarantineStatus: "verified",
    source: "stock",
    createdAt: 1796860800000
  },
  {
    id: "ckpt:inkling2-agent-q-preview",
    orgId: "stock",
    name: "Inkling-2-Mini Agent Q Preview",
    description: "Agentic software engineering LoRA trained on Inkling-2-Mini via Cloud TPU RLVR.",
    baseModel: INKLING_2_MINI_MODEL_ID,
    modelFamily: "inkling2_mini",
    mode: "chat",
    rank: 32,
    gcsUri: "gs://openagentsgemini-psionic-mirror-us-central1/inkling2/checkpoints/agent-q-preview/adapter_model.safetensors",
    sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    quarantineStatus: "verified",
    source: "stock",
    createdAt: 1796947200000
  },
  {
    id: "ckpt:inkling2-sarah-soul",
    orgId: "stock",
    name: "Inkling-2-Mini Sarah Soul",
    description: "OpenAgents persona and review voice adapter on Inkling-2-Mini.",
    baseModel: INKLING_2_MINI_MODEL_ID,
    modelFamily: "inkling2_mini",
    mode: "chat",
    rank: 16,
    gcsUri: "gs://openagentsgemini-psionic-mirror-us-central1/inkling2/checkpoints/sarah-soul/adapter_model.safetensors",
    sha256: "4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a",
    quarantineStatus: "verified",
    source: "stock",
    createdAt: 1797033600000
  },
  {
    id: "ckpt:inkling2-base-coax-sft",
    orgId: "stock",
    name: "Inkling-2-Mini-Base Coax Completion",
    description: "Raw code-completion adapter tuned for Coax and systems C11 continuation.",
    baseModel: INKLING_2_MINI_BASE_MODEL_ID,
    modelFamily: "inkling2_mini_base",
    mode: "completions",
    rank: 32,
    gcsUri: "gs://openagentsgemini-psionic-mirror-us-central1/inkling2/checkpoints/base-coax-sft/adapter_model.safetensors",
    sha256: "ef2d127de37b942baad06145e54b0c619a1f22327b2ebbcfbec78f5564afe39d",
    quarantineStatus: "verified",
    source: "stock",
    createdAt: 1797033600000
  }
]

export const normalizeCheckpointId = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.toLowerCase().startsWith("ckpt:")) {
    return `ckpt:${trimmed.slice(5).trim()}`
  }
  return `ckpt:${trimmed}`
}

export const resolveBaseModelFamily = (
  baseModel: string
): {
  readonly canonicalBaseModel: string
  readonly modelFamily: FleetModelFamily
  readonly defaultMode: PlaygroundCheckpointMode
  readonly maxCtxTokens: number
  readonly upstreamModel: string
  readonly supportsVision: boolean
} | null => {
  const clean = baseModel.trim().toLowerCase()
  if (
    clean === INKLING_2_MINI_MODEL_ID ||
    clean === "inkling-2-mini-1m" ||
    clean === INKLING_2_MINI_64K_MODEL_ID ||
    clean === "psionic/inkling-2-mini" ||
    clean === "openagents/inkling-2-mini" ||
    clean === "inkling-2-mini-uncensored-lora" ||
    clean === "inkling-2-mini-uncensored-maple" ||
    clean === "inkling-2-mini-uncensored-q4k" ||
    clean === "inkling-2-mini-uncensored-iq3s" ||
    clean === "inkling-2-mini-uncensored-iq2m" ||
    clean === "inkling-2-mini-abliterated-mix16g" ||
    clean === "inkling-2-mini-abliterated-mix12g"
  ) {
    return {
      canonicalBaseModel: INKLING_2_MINI_MODEL_ID,
      modelFamily: "inkling2_mini",
      defaultMode: "chat",
      maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      upstreamModel: INKLING_2_MINI_MODEL_ID,
      supportsVision: true
    }
  }
  if (
    clean === INKLING_2_MINI_BASE_MODEL_ID ||
    clean === "psionic/inkling-2-mini-base" ||
    clean === "openagents/inkling-2-mini-base"
  ) {
    return {
      canonicalBaseModel: INKLING_2_MINI_BASE_MODEL_ID,
      modelFamily: "inkling2_mini_base",
      defaultMode: "completions",
      maxCtxTokens: FLEET_INKLING_BASE_MAX_CTX_TOKENS,
      upstreamModel: INKLING_2_MINI_BASE_MODEL_ID,
      supportsVision: false
    }
  }
  if (
    clean === "openagents/pq4a" ||
    clean === "openagents/pq4a-confidential" ||
    clean === "pq4a" ||
    clean === "pq4a-confidential" ||
    clean === "confidential/pq4a" ||
    clean === "psionic-qwen4" ||
    clean === "confidential/psionic-qwen4" ||
    clean === "qwen4-35b-a3b" ||
    clean === "qwen4" ||
    clean === "psionic/qwen4-35b-a3b" ||
    clean === "qwen4-35b-a3b-q4km" ||
    clean === "qwen4-35b-a3b-iq2xs" ||
    clean === "qwen4-35b-a3b-q8_0"
  ) {
    return {
      canonicalBaseModel: "pq4a",
      modelFamily: "qwen4",
      defaultMode: "chat",
      maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      upstreamModel: "qwen4-35b-a3b",
      supportsVision: true
    }
  }
  if (
    clean === "openagents/muse-glimmer-1.5" ||
    clean === "openagents/muse-glimmer-1.5-confidential" ||
    clean === "muse-glimmer-1.5" ||
    clean === "muse-glimmer" ||
    clean === "psionic-glimmer"
  ) {
    return {
      canonicalBaseModel: "openagents/muse-glimmer-1.5",
      modelFamily: "muse_glimmer",
      defaultMode: "chat",
      maxCtxTokens: 32_768,
      upstreamModel: "openagents/muse-glimmer-1.5",
      supportsVision: true
    }
  }
  return null
}

const slugifyCheckpointName = (name: string): string => {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  const suffix = crypto.randomBytes(3).toString("hex")
  return base.length > 0 ? `${base}-${suffix}` : `adapter-${suffix}`
}

interface PlaygroundCheckpointSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly checkpointId: string
  readonly displayId: string
  readonly orgId: string
  readonly name: string
  readonly description?: string | undefined
  readonly baseModel: string
  readonly modelFamily: FleetModelFamily
  readonly mode: PlaygroundCheckpointMode
  readonly rank: number
  readonly gcsUri: string
  readonly sha256: string
  readonly manifestSig?: string | undefined
  readonly quarantineStatus: PlaygroundCheckpointQuarantineStatus
  readonly source: PlaygroundCheckpointRecord["source"]
  readonly createdAt: number
  readonly updatedAtMs: number
}

interface LegacyCheckpointRpcLike {
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<T, unknown>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<T, unknown>
}

const fromSqlCheckpointDoc = (doc: PlaygroundCheckpointSqlDoc): PlaygroundCheckpointRecord => ({
  id: doc.displayId || doc.checkpointId,
  orgId: doc.orgId,
  name: doc.name,
  ...(doc.description !== undefined ? { description: doc.description } : {}),
  baseModel: doc.baseModel,
  modelFamily: doc.modelFamily,
  mode: doc.mode,
  rank: doc.rank,
  gcsUri: doc.gcsUri,
  sha256: doc.sha256,
  ...(doc.manifestSig !== undefined ? { manifestSig: doc.manifestSig } : {}),
  quarantineStatus: doc.quarantineStatus,
  source: doc.source,
  createdAt: doc.createdAt
})

export class PlaygroundCheckpointRegistry {
  private readonly stockById = new Map<string, PlaygroundCheckpointRecord>()
  private readonly orgCheckpoints = new Map<string, Map<string, PlaygroundCheckpointRecord>>()
  private readonly getDbEffect: Effect.Effect<DbApi, unknown> | undefined
  private readonly legacyRpc: LegacyCheckpointRpcLike | undefined

  static makeEffuseDb(opts: {
    readonly db: DbApi
    readonly initialStock?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
  }): PlaygroundCheckpointRegistry {
    return new PlaygroundCheckpointRegistry(opts.initialStock, { db: opts.db })
  }

  static makeMemory(
    initialStock: ReadonlyArray<PlaygroundCheckpointRecord> = STOCK_PLAYGROUND_CHECKPOINTS
  ): PlaygroundCheckpointRegistry {
    const lazy = createLazyIsolatedEffuseDeps()
    return new PlaygroundCheckpointRegistry(initialStock, {
      getDbEffect: Effect.map(lazy.getDeps(), (d) => d.db)
    })
  }

  constructor(
    initialStock: ReadonlyArray<PlaygroundCheckpointRecord> = STOCK_PLAYGROUND_CHECKPOINTS,
    opts?: {
      readonly db?: DbApi | undefined
      readonly getDbEffect?: Effect.Effect<DbApi, unknown> | undefined
      readonly convexAdmin?: LegacyCheckpointRpcLike | undefined
    }
  ) {
    this.getDbEffect =
      opts?.db !== undefined
        ? Effect.succeed(opts.db)
        : opts?.getDbEffect !== undefined
          ? opts.getDbEffect
          : opts?.convexAdmin === undefined
            ? Effect.map(createLazyIsolatedEffuseDeps().getDeps(), (d) => d.db)
            : undefined
    this.legacyRpc = opts?.convexAdmin
    for (const ckpt of initialStock) {
      this.stockById.set(ckpt.id.toLowerCase(), ckpt)
    }
  }

  hydrateForOrgEffect(orgId: string): Effect.Effect<ReadonlyArray<PlaygroundCheckpointRecord>> {
    const cleanOrg = orgId.trim()
    if (cleanOrg.length === 0) {
      return Effect.succeed([])
    }
    const self = this
    if (self.getDbEffect) {
      return Effect.gen(function* () {
        const db = yield* self.getDbEffect!
        const q = db.quoteIdent
        const docs = yield* queryCatalogDocs<PlaygroundCheckpointSqlDoc>(
          db,
          playgroundCheckpointsTable,
          `WHERE ${q("org_id")} = ? ORDER BY ${q("created_at")} DESC`,
          [cleanOrg]
        )
        let orgMap = self.orgCheckpoints.get(cleanOrg)
        if (!orgMap) {
          orgMap = new Map<string, PlaygroundCheckpointRecord>()
          self.orgCheckpoints.set(cleanOrg, orgMap)
        }
        const records = docs.map(fromSqlCheckpointDoc)
        for (const rec of records) {
          orgMap.set(rec.id.toLowerCase(), rec)
        }
        return records
      }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<PlaygroundCheckpointRecord>))
    }
    if (!self.legacyRpc) {
      return Effect.succeed([])
    }
    return self.legacyRpc
      .query<ReadonlyArray<PlaygroundCheckpointSqlDoc>>(
        "mesh:listPlaygroundCheckpointsByOrgInternal",
        { orgId: cleanOrg }
      )
      .pipe(
        Effect.map((docs) => {
          let orgMap = self.orgCheckpoints.get(cleanOrg)
          if (!orgMap) {
            orgMap = new Map<string, PlaygroundCheckpointRecord>()
            self.orgCheckpoints.set(cleanOrg, orgMap)
          }
          const records = docs.map(fromSqlCheckpointDoc)
          for (const rec of records) {
            orgMap.set(rec.id.toLowerCase(), rec)
          }
          return records
        }),
        Effect.orElseSucceed(() => [] as ReadonlyArray<PlaygroundCheckpointRecord>)
      )
  }

  resolveForOrgEffect(
    checkpointId: string,
    orgId: string,
    extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord>
  ): Effect.Effect<PlaygroundCheckpointRecord | null> {
    const self = this
    return Effect.gen(function* () {
      const cleanOrg = orgId.trim()
      const normId = normalizeCheckpointId(checkpointId).toLowerCase()
      if (self.getDbEffect && cleanOrg.length > 0) {
        const doc = yield* Effect.gen(function* () {
          const db = yield* self.getDbEffect!
          const q = db.quoteIdent
          return yield* queryFirstCatalogDoc<PlaygroundCheckpointSqlDoc>(
            db,
            playgroundCheckpointsTable,
            `WHERE ${q("org_id")} = ? AND ${q("checkpoint_id")} = ?`,
            [cleanOrg, normId]
          )
        }).pipe(Effect.orElseSucceed(() => null))
        if (doc !== null) {
          const rec = fromSqlCheckpointDoc(doc)
          let orgMap = self.orgCheckpoints.get(cleanOrg)
          if (!orgMap) {
            orgMap = new Map<string, PlaygroundCheckpointRecord>()
            self.orgCheckpoints.set(cleanOrg, orgMap)
          }
          orgMap.set(normId, rec)
          return rec
        }
      } else if (self.legacyRpc && cleanOrg.length > 0) {
        const doc = yield* self.legacyRpc
          .query<PlaygroundCheckpointSqlDoc | null>("mesh:getPlaygroundCheckpointInternal", {
            orgId: cleanOrg,
            checkpointId: normId
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (doc !== null) {
          const rec = fromSqlCheckpointDoc(doc)
          let orgMap = self.orgCheckpoints.get(cleanOrg)
          if (!orgMap) {
            orgMap = new Map<string, PlaygroundCheckpointRecord>()
            self.orgCheckpoints.set(cleanOrg, orgMap)
          }
          orgMap.set(normId, rec)
          return rec
        }
      }
      return self.resolveForOrg(checkpointId, orgId, extraCheckpoints)
    })
  }

  listForOrgEffect(
    orgId: string,
    opts?: {
      readonly baseModel?: string | undefined
      readonly mode?: PlaygroundCheckpointMode | undefined
      readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
    }
  ): Effect.Effect<ReadonlyArray<PlaygroundCheckpointRecord>> {
    const self = this
    return Effect.gen(function* () {
      yield* self.hydrateForOrgEffect(orgId)
      return self.listForOrg(orgId, opts)
    })
  }

  registerForOrgEffect(
    orgId: string,
    input: RegisterPlaygroundCheckpointInput
  ): Effect.Effect<RegisterCheckpointResult> {
    const self = this
    return Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const localRes = self.registerForOrg(orgId, input, nowMs)
      if (!localRes.ok) {
        return localRes
      }
      const rec = localRes.checkpoint
      if (self.getDbEffect) {
        const savedOpt = yield* Effect.gen(function* () {
          const db = yield* self.getDbEffect!
          const q = db.quoteIdent
          const existing = yield* queryFirstCatalogDoc<PlaygroundCheckpointSqlDoc>(
            db,
            playgroundCheckpointsTable,
            `WHERE ${q("org_id")} = ? AND ${q("checkpoint_id")} = ?`,
            [rec.orgId, rec.id.toLowerCase()]
          )
          return yield* upsertCatalogDoc<PlaygroundCheckpointSqlDoc>(
            db,
            playgroundCheckpointsTable,
            {
              ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
              checkpointId: rec.id.toLowerCase(),
              displayId: rec.id,
              orgId: rec.orgId,
              name: rec.name,
              ...(rec.description !== undefined ? { description: rec.description } : {}),
              baseModel: rec.baseModel,
              modelFamily: rec.modelFamily,
              mode: rec.mode,
              rank: rec.rank,
              gcsUri: rec.gcsUri,
              sha256: rec.sha256,
              ...(rec.manifestSig !== undefined ? { manifestSig: rec.manifestSig } : {}),
              quarantineStatus: rec.quarantineStatus,
              source: rec.source,
              createdAt: rec.createdAt,
              updatedAtMs: nowMs
            },
            nowMs
          )
        }).pipe(Effect.option)

        if (savedOpt._tag === "None") {
          return {
            ok: false as const,
            status: 503,
            code: "storage_error",
            error: "Failed to persist registered checkpoint to database."
          }
        }
        return { ok: true as const, checkpoint: fromSqlCheckpointDoc(savedOpt.value) }
      }

      if (!self.legacyRpc) {
        return localRes
      }
      const saved = yield* self.legacyRpc
        .mutation<PlaygroundCheckpointSqlDoc>("mesh:upsertPlaygroundCheckpointInternal", {
          checkpointId: rec.id.toLowerCase(),
          displayId: rec.id,
          orgId: rec.orgId,
          name: rec.name,
          ...(rec.description !== undefined ? { description: rec.description } : {}),
          baseModel: rec.baseModel,
          modelFamily: rec.modelFamily,
          mode: rec.mode,
          rank: rec.rank,
          gcsUri: rec.gcsUri,
          sha256: rec.sha256,
          ...(rec.manifestSig !== undefined ? { manifestSig: rec.manifestSig } : {}),
          quarantineStatus: rec.quarantineStatus,
          source: rec.source,
          createdAt: rec.createdAt,
          updatedAtMs: nowMs
        })
        .pipe(Effect.option)

      if (saved._tag === "None") {
        return {
          ok: false as const,
          status: 503,
          code: "storage_error",
          error: "Failed to persist registered checkpoint to storage."
        }
      }
      return { ok: true as const, checkpoint: fromSqlCheckpointDoc(saved.value) }
    })
  }

  listForOrg(
    orgId: string,
    opts?: {
      readonly baseModel?: string | undefined
      readonly mode?: PlaygroundCheckpointMode | undefined
      readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
    }
  ): ReadonlyArray<PlaygroundCheckpointRecord> {
    const cleanOrg = orgId.trim()
    const merged = new Map<string, PlaygroundCheckpointRecord>()
    for (const ckpt of this.stockById.values()) {
      merged.set(ckpt.id.toLowerCase(), ckpt)
    }
    if (opts?.extraCheckpoints) {
      for (const ckpt of opts.extraCheckpoints) {
        if (ckpt.orgId === "stock" || ckpt.orgId === cleanOrg) {
          merged.set(ckpt.id.toLowerCase(), ckpt)
        }
      }
    }
    const orgMap = cleanOrg.length > 0 ? this.orgCheckpoints.get(cleanOrg) : undefined
    if (orgMap) {
      for (const ckpt of orgMap.values()) {
        merged.set(ckpt.id.toLowerCase(), ckpt)
      }
    }

    const baseFilter = opts?.baseModel?.trim().toLowerCase()
    const modeFilter = opts?.mode
    const out: Array<PlaygroundCheckpointRecord> = []
    for (const ckpt of merged.values()) {
      if (baseFilter && baseFilter.length > 0 && ckpt.baseModel.toLowerCase() !== baseFilter) {
        continue
      }
      if (modeFilter && ckpt.mode !== modeFilter) {
        continue
      }
      out.push(ckpt)
    }
    return out.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  }

  resolveForOrg(
    checkpointId: string,
    orgId: string,
    extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord>
  ): PlaygroundCheckpointRecord | null {
    const normId = normalizeCheckpointId(checkpointId).toLowerCase()
    const cleanOrg = orgId.trim()
    if (cleanOrg.length > 0) {
      const orgFound = this.orgCheckpoints.get(cleanOrg)?.get(normId)
      if (orgFound) return orgFound
    }
    if (extraCheckpoints) {
      const extraFound = extraCheckpoints.find(
        (c) => c.id.toLowerCase() === normId && (c.orgId === "stock" || c.orgId === cleanOrg)
      )
      if (extraFound) return extraFound
    }
    return this.stockById.get(normId) ?? null
  }

  registerForOrg(
    orgId: string,
    input: RegisterPlaygroundCheckpointInput,
    nowMs: number = Date.now()
  ): RegisterCheckpointResult {
    const cleanOrg = orgId.trim()
    if (cleanOrg.length === 0) {
      return {
        ok: false,
        status: 403,
        code: "invalid_org",
        error: "An authenticated organization or account is required to register checkpoints."
      }
    }
    const name = typeof input.name === "string" ? input.name.trim() : ""
    if (name.length < 2 || name.length > 120) {
      return {
        ok: false,
        status: 400,
        code: "invalid_checkpoint",
        error: "Checkpoint name must be between 2 and 120 characters."
      }
    }
    const baseSpec = resolveBaseModelFamily(input.baseModel ?? "")
    if (!baseSpec) {
      return {
        ok: false,
        status: 400,
        code: "unsupported_base_model",
        error: `Unsupported checkpoint baseModel "${String(input.baseModel ?? "")}". Expected inkling-2-mini, inkling-2-mini-base, or pq4a.`
      }
    }
    const gcsUri = typeof input.gcsUri === "string" ? input.gcsUri.trim() : ""
    if (!gcsUri.startsWith("gs://") || gcsUri.length < 8 || /\s/.test(gcsUri)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_gcs_uri",
        error: "Checkpoint gcsUri must be a valid gs:// URI with no whitespace."
      }
    }
    const sha256 = typeof input.sha256 === "string" ? input.sha256.trim().toLowerCase() : ""
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_sha256",
        error: "Checkpoint sha256 must be a 64-character lowercase hex digest."
      }
    }
    const mode: PlaygroundCheckpointMode =
      input.mode === "chat" || input.mode === "completions" ? input.mode : baseSpec.defaultMode
    const rank =
      typeof input.rank === "number" && Number.isFinite(input.rank) && input.rank >= 1 && input.rank <= 256
        ? Math.trunc(input.rank)
        : 32
    const rawId =
      typeof input.id === "string" && input.id.trim().length > 0
        ? normalizeCheckpointId(input.id)
        : `ckpt:${slugifyCheckpointName(name)}`
    if (!/^ckpt:[a-zA-Z0-9][a-zA-Z0-9._:-]{1,95}$/.test(rawId)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_checkpoint_id",
        error: "Checkpoint id must match ckpt:<alphanumeric-slug>."
      }
    }
    if (this.stockById.has(rawId.toLowerCase())) {
      return {
        ok: false,
        status: 409,
        code: "checkpoint_id_reserved",
        error: `Checkpoint id "${rawId}" conflicts with a stock OpenAgents checkpoint.`
      }
    }
    const quarantineStatus: PlaygroundCheckpointQuarantineStatus =
      input.quarantineStatus === "verified" ||
      input.quarantineStatus === "quarantined" ||
      input.quarantineStatus === "pending"
        ? input.quarantineStatus
        : "verified"
    const description =
      typeof input.description === "string" && input.description.trim().length > 0
        ? input.description.trim().slice(0, 400)
        : undefined
    const manifestSig =
      typeof input.manifestSig === "string" && input.manifestSig.trim().length > 0
        ? input.manifestSig.trim()
        : undefined

    const record: PlaygroundCheckpointRecord = {
      id: rawId,
      orgId: cleanOrg,
      name,
      ...(description !== undefined ? { description } : {}),
      baseModel: baseSpec.canonicalBaseModel,
      modelFamily: baseSpec.modelFamily,
      mode,
      rank,
      gcsUri,
      sha256,
      ...(manifestSig !== undefined ? { manifestSig } : {}),
      quarantineStatus,
      source: "org_registered",
      createdAt: nowMs
    }

    let orgMap = this.orgCheckpoints.get(cleanOrg)
    if (!orgMap) {
      orgMap = new Map<string, PlaygroundCheckpointRecord>()
      this.orgCheckpoints.set(cleanOrg, orgMap)
    }
    orgMap.set(record.id.toLowerCase(), record)
    return { ok: true, checkpoint: record }
  }
}

export interface FreeTierRateLimitVerdict {
  readonly allowed: boolean
  readonly limit: number
  readonly remaining: number
  readonly retryAfterSec: number
}

export class FreeTierRateLimiter {
  private readonly buckets = new Map<string, Array<number>>()
  private readonly maxRequests: number
  private readonly windowMs: number

  constructor(opts?: {
    readonly maxRequests?: number | undefined
    readonly windowMs?: number | undefined
  }) {
    this.maxRequests = Math.max(
      1,
      Math.trunc(opts?.maxRequests ?? DEFAULT_FREE_TIER_MAX_REQUESTS_PER_WINDOW)
    )
    this.windowMs = Math.max(1_000, Math.trunc(opts?.windowMs ?? DEFAULT_FREE_TIER_WINDOW_MS))
  }

  checkAndConsume(key: string, nowMs: number = Date.now()): FreeTierRateLimitVerdict {
    const cleanKey = key.trim() || "anonymous"
    const cutoff = nowMs - this.windowMs
    const prev = this.buckets.get(cleanKey) ?? []
    const active = prev.filter((ts) => ts > cutoff)
    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1_000))
      this.buckets.set(cleanKey, active)
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSec
      }
    }
    active.push(nowMs)
    this.buckets.set(cleanKey, active)
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSec: 0
    }
  }
}

// ---------------------------------------------------------------------------
// Exa `web_search` Gateway Loop Helper
// ---------------------------------------------------------------------------

export interface PlaygroundWebSearchCitation {
  readonly index: number
  readonly title: string
  readonly url: string
  readonly publishedDate?: string | undefined
  readonly snippet: string
}

export interface PlaygroundWebSearchOutcome {
  readonly status: "active" | "unconfigured" | "error" | "skipped"
  readonly query: string
  readonly results: ReadonlyArray<PlaygroundWebSearchCitation>
  readonly note?: string | undefined
}

export const hasWebSearchEnabled = (rawBody: Readonly<Record<string, unknown>>): boolean => {
  if (rawBody["web_search"] === true) return true
  const tools = rawBody["tools"]
  if (Array.isArray(tools)) {
    for (const item of tools) {
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        const typeStr = typeof rec["type"] === "string" ? rec["type"].trim().toLowerCase() : ""
        if (typeStr === "web_search" || typeStr === "web_search_preview") return true
      }
    }
  }
  return false
}

export const extractLatestUserQuery = (
  rawBody: Readonly<Record<string, unknown>>
): string => {
  if (typeof rawBody["web_search_query"] === "string" && rawBody["web_search_query"].trim().length > 0) {
    return rawBody["web_search_query"].trim().slice(0, 500)
  }
  const messages = rawBody["messages"]
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) continue
    const rec = msg as Record<string, unknown>
    if (rec["role"] !== "user") continue
    const content = rec["content"]
    if (typeof content === "string" && content.trim().length > 0) {
      return content.trim().slice(0, 500)
    }
    if (Array.isArray(content)) {
      const parts: Array<string> = []
      for (const part of content) {
        if (typeof part === "object" && part !== null && !Array.isArray(part)) {
          const text = (part as Record<string, unknown>)["text"]
          if (typeof text === "string" && text.trim().length > 0) parts.push(text.trim())
        }
      }
      const joined = parts.join(" ").trim()
      if (joined.length > 0) return joined.slice(0, 500)
    }
  }
  return ""
}

export const resolveExaConfigEffect = (): Effect.Effect<{
  readonly exaApiKey: string
  readonly exaBaseUrl: string
}> =>
  Effect.gen(function*() {
    const readOpt = (name: string, fallback: string) =>
      Effect.suspend(() =>
        Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
      ).pipe(Effect.orElseSucceed(() => fallback))

    const primaryKey = (yield* readOpt("EXA_API_KEY", "")).trim()
    const fallbackKey = primaryKey.length > 0 ? primaryKey : (yield* readOpt("OA_EXA_API_KEY", "")).trim()
    const primaryUrl = (yield* readOpt("EXA_BASE_URL", "")).trim()
    const fallbackUrl =
      primaryUrl.length > 0
        ? primaryUrl
        : (yield* readOpt("OA_EXA_BASE_URL", EXA_DEFAULT_BASE_URL)).trim()
    return {
      exaApiKey: fallbackKey,
      exaBaseUrl: fallbackUrl || EXA_DEFAULT_BASE_URL
    }
  })

export const executePlaygroundWebSearch = async (input: {
  readonly query: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
  readonly signal?: AbortSignal | undefined
  readonly numResults?: number | undefined
}): Promise<PlaygroundWebSearchOutcome> => {
  const query = input.query.trim()
  if (query.length === 0) {
    return {
      status: "skipped",
      query: "",
      results: [],
      note: "No user query found for web_search."
    }
  }
  const exaApiKey = (input.env["EXA_API_KEY"] ?? input.env["OA_EXA_API_KEY"] ?? "").trim()
  if (exaApiKey.length === 0) {
    return {
      status: "unconfigured",
      query,
      results: [],
      note: "Web search is not configured in this environment (EXA_API_KEY is unset). Answer from model knowledge and mention that live web search is unavailable."
    }
  }
  const exaBaseUrl = (
    input.env["EXA_BASE_URL"] ??
    input.env["OA_EXA_BASE_URL"] ??
    EXA_DEFAULT_BASE_URL
  )
    .trim()
    .replace(/\/+$/, "")
  const numResults = Math.max(1, Math.min(8, Math.trunc(input.numResults ?? 5)))

  const timeoutController = new AbortController()
  const timer = setTimeout(() => timeoutController.abort(), EXA_SEARCH_TIMEOUT_MS)
  const onParentAbort = () => timeoutController.abort()
  input.signal?.addEventListener("abort", onParentAbort, { once: true })

  try {
    const res = await input.fetchImpl(`${exaBaseUrl}/search`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": exaApiKey
      },
      body: JSON.stringify({
        query,
        numResults,
        type: "auto",
        contents: { highlights: { dynamic: true } }
      }),
      signal: timeoutController.signal
    })
    if (!res.ok) {
      return {
        status: "error",
        query,
        results: [],
        note: `Live web search returned HTTP ${res.status}; answer from model knowledge if possible.`
      }
    }
    const json = (await res.json()) as Record<string, unknown>
    const rawResults = Array.isArray(json["results"]) ? json["results"] : []
    const citations: Array<PlaygroundWebSearchCitation> = []
    for (const item of rawResults) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const rec = item as Record<string, unknown>
      const url = typeof rec["url"] === "string" ? rec["url"].trim() : ""
      if (url.length === 0) continue
      const title =
        typeof rec["title"] === "string" && rec["title"].trim().length > 0
          ? rec["title"].trim()
          : url
      const publishedDate =
        typeof rec["publishedDate"] === "string" && rec["publishedDate"].trim().length > 0
          ? rec["publishedDate"].trim()
          : undefined
      let snippet = ""
      if (Array.isArray(rec["highlights"])) {
        snippet = rec["highlights"]
          .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
          .join(" ")
          .trim()
      } else if (typeof rec["text"] === "string") {
        snippet = rec["text"].trim()
      } else if (typeof rec["summary"] === "string") {
        snippet = rec["summary"].trim()
      }
      citations.push({
        index: citations.length + 1,
        title: title.slice(0, 180),
        url,
        ...(publishedDate !== undefined ? { publishedDate } : {}),
        snippet: snippet.slice(0, 600)
      })
    }
    return {
      status: "active",
      query,
      results: citations
    }
  } catch {
    return {
      status: "error",
      query,
      results: [],
      note: "Live web search timed out or was unreachable; answer from model knowledge."
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onParentAbort)
  }
}

export const injectWebSearchContextIntoMessages = (
  messages: ReadonlyArray<unknown>,
  outcome: PlaygroundWebSearchOutcome
): ReadonlyArray<unknown> => {
  if (outcome.status === "skipped") return messages
  let contextBlock = ""
  if (outcome.status === "active" && outcome.results.length > 0) {
    const lines = outcome.results.map((r) => {
      const dateTag = r.publishedDate ? ` (${r.publishedDate})` : ""
      return `[${r.index}] ${r.title}${dateTag} — ${r.url}\n${r.snippet}`
    })
    contextBlock = [
      `[Live Web Search Results for: "${outcome.query}"]`,
      "Use these fresh sources when answering and cite them inline as [1], [2], etc.:",
      ...lines
    ].join("\n")
  } else if (outcome.note) {
    contextBlock = `[Web Search Status] ${outcome.note}`
  }
  if (contextBlock.length === 0) return messages

  const next = [...messages]
  const first = next[0]
  if (
    typeof first === "object" &&
    first !== null &&
    !Array.isArray(first) &&
    (first as Record<string, unknown>)["role"] === "system" &&
    typeof (first as Record<string, unknown>)["content"] === "string"
  ) {
    const sysRec = first as Record<string, unknown>
    next[0] = {
      ...sysRec,
      content: `${String(sysRec["content"])}\n\n${contextBlock}`
    }
    return next
  }
  return [{ role: "system", content: contextBlock }, ...next]
}

export const formatWebSearchSseComment = (outcome: PlaygroundWebSearchOutcome): string =>
  `: oa-web-search ${JSON.stringify({
    status: outcome.status,
    query: outcome.query,
    citations: outcome.results.map((r) => ({
      index: r.index,
      title: r.title,
      url: r.url,
      ...(r.publishedDate !== undefined ? { publishedDate: r.publishedDate } : {})
    })),
    ...(outcome.note !== undefined ? { note: outcome.note } : {})
  })}\n\n`

export class PlaygroundCheckpointService extends Context.Service<
  PlaygroundCheckpointService,
  PlaygroundCheckpointRegistry
>()("openagents/PlaygroundCheckpointService") {
  static readonly makeEffuseDb = PlaygroundCheckpointRegistry.makeEffuseDb
  static readonly makeMemory = PlaygroundCheckpointRegistry.makeMemory

  static readonly layerEffuseDb = (opts: {
    readonly db: DbApi
    readonly initialStock?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
  }): Layer.Layer<PlaygroundCheckpointService> =>
    Layer.succeed(
      PlaygroundCheckpointService,
      PlaygroundCheckpointService.of(PlaygroundCheckpointRegistry.makeEffuseDb(opts))
    )

  static readonly layerMemory = Layer.sync(PlaygroundCheckpointService, () =>
    PlaygroundCheckpointService.of(PlaygroundCheckpointRegistry.makeMemory())
  )

  static readonly layerFromEnv: Layer.Layer<PlaygroundCheckpointService> = Layer.effect(
    PlaygroundCheckpointService,
    Effect.gen(function* () {
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return PlaygroundCheckpointService.of(
        PlaygroundCheckpointRegistry.makeEffuseDb({ db: deps.db })
      )
    })
  )
}
