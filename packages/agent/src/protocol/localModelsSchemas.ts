/**
 * Shared Effect v4 wire contracts for the 16-endpoint `/api/local-models/*`
 * control plane (`#15121`, Epic `#15128`).
 *
 * Pure local protocol module — zero cloud hostnames, auth endpoints, or
 * hardcoded loopback sidecar port strings.
 */
import * as Schema from "effect/Schema"

export const LocalHardwareBackend = Schema.Literals(["metal", "cuda", "none"])
export type LocalHardwareBackend = typeof LocalHardwareBackend.Type

export const LocalHardwareTier = Schema.Literals([
  "pq4a-ready",
  "compact-only",
  "cloud-only"
])
export type LocalHardwareTier = typeof LocalHardwareTier.Type

export interface LocalHardwareSnapshot {
  readonly backend: LocalHardwareBackend
  readonly deviceName: string
  readonly unifiedMemory: boolean
  readonly systemRamGiB: number
  readonly osFreeHeadroomGiB: number
  readonly usableDeviceGiB: number
  readonly freeDiskBytes: number
  readonly hardwareTier: LocalHardwareTier
  readonly deviceSummary: string
  readonly binaryAvailable: boolean
}

export const LocalHardwareSnapshot = Schema.Struct({
  backend: LocalHardwareBackend,
  deviceName: Schema.String,
  unifiedMemory: Schema.Boolean,
  systemRamGiB: Schema.Number,
  osFreeHeadroomGiB: Schema.Number,
  usableDeviceGiB: Schema.Number,
  freeDiskBytes: Schema.Number,
  hardwareTier: LocalHardwareTier,
  deviceSummary: Schema.String,
  binaryAvailable: Schema.Boolean
}) satisfies Schema.Schema<LocalHardwareSnapshot>

export const LocalModelPackFit = Schema.Literals([
  "recommended",
  "fits",
  "tight",
  "too_large"
])
export type LocalModelPackFit = typeof LocalModelPackFit.Type

export const LocalModelBlobSourceKind = Schema.Literals([
  "ollama",
  "huggingface",
  "lmstudio",
  "openagents",
  "custom"
])
export type LocalModelBlobSourceKind = typeof LocalModelBlobSourceKind.Type

export const LocalModelCatalogSourceKind = Schema.Literals([
  "catalog",
  "sideloaded",
  "browsed"
])
export type LocalModelCatalogSourceKind = typeof LocalModelCatalogSourceKind.Type

export interface LocalModelCatalogEntry {
  readonly id: string
  readonly displayName: string
  readonly shortName: string
  readonly tagline?: string | undefined
  readonly fit: LocalModelPackFit
  readonly totalDeviceGiB: number
  readonly pleMmapGiB: number
  readonly recommendedCtx: number
  readonly downloadBytes: number
  readonly reusableBlobSavedBytes: number
  readonly netDownloadBytes: number
  readonly installed: boolean
  readonly active: boolean
  readonly loaded: boolean
  readonly sourceKind?: LocalModelCatalogSourceKind | undefined
  readonly filePath?: string | null | undefined
}

export const LocalModelCatalogEntry = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  shortName: Schema.String,
  tagline: Schema.optional(Schema.String),
  fit: LocalModelPackFit,
  totalDeviceGiB: Schema.Number,
  pleMmapGiB: Schema.Number,
  recommendedCtx: Schema.Number,
  downloadBytes: Schema.Number,
  reusableBlobSavedBytes: Schema.Number,
  netDownloadBytes: Schema.Number,
  installed: Schema.Boolean,
  active: Schema.Boolean,
  loaded: Schema.Boolean,
  sourceKind: Schema.optional(LocalModelCatalogSourceKind),
  filePath: Schema.optional(Schema.NullOr(Schema.String))
}) satisfies Schema.Schema<LocalModelCatalogEntry>

export interface LocalModelCatalogResponse {
  readonly hardwareTier: LocalHardwareTier
  readonly packs: ReadonlyArray<LocalModelCatalogEntry>
}

export const LocalModelCatalogResponse = Schema.Struct({
  hardwareTier: LocalHardwareTier,
  packs: Schema.Array(LocalModelCatalogEntry)
}) satisfies Schema.Schema<LocalModelCatalogResponse>

export interface SidecarTierStatus {
  readonly running: boolean
  readonly ready: boolean
  readonly port: number | null
  readonly baseUrl: string | null
  readonly pid?: number | null | undefined
  readonly rssMb?: number | null | undefined
  readonly error?: string | null | undefined
}

export const SidecarTierStatus = Schema.Struct({
  running: Schema.Boolean,
  ready: Schema.Boolean,
  port: Schema.NullOr(Schema.Number),
  baseUrl: Schema.NullOr(Schema.String),
  pid: Schema.optional(Schema.NullOr(Schema.Number)),
  rssMb: Schema.optional(Schema.NullOr(Schema.Number)),
  error: Schema.optional(Schema.NullOr(Schema.String))
}) satisfies Schema.Schema<SidecarTierStatus>

export interface LocalModelsS2ServerStatus extends SidecarTierStatus {
  readonly loadedModelId: string | null
  readonly vramGiB: number
  readonly kvSlotsBusy: number
  readonly contested: boolean
  readonly holderPid: number | null
  readonly holderCmd: string | null
}

export const LocalModelsS2ServerStatus = Schema.Struct({
  ...SidecarTierStatus.fields,
  loadedModelId: Schema.NullOr(Schema.String),
  vramGiB: Schema.Number,
  kvSlotsBusy: Schema.Number,
  contested: Schema.Boolean,
  holderPid: Schema.NullOr(Schema.Number),
  holderCmd: Schema.NullOr(Schema.String)
}) satisfies Schema.Schema<LocalModelsS2ServerStatus>

export interface LocalModelsStatusResponse {
  readonly stoppedByUser: boolean
  readonly stopFencePath: string
  readonly activeModelId?: string | null | undefined
  readonly s1Zealot: SidecarTierStatus
  readonly s15Dragoon: SidecarTierStatus
  readonly s2Server: LocalModelsS2ServerStatus
}

export const LocalModelsStatusResponse = Schema.Struct({
  stoppedByUser: Schema.Boolean,
  stopFencePath: Schema.String,
  activeModelId: Schema.optional(Schema.NullOr(Schema.String)),
  s1Zealot: SidecarTierStatus,
  s15Dragoon: SidecarTierStatus,
  s2Server: LocalModelsS2ServerStatus
}) satisfies Schema.Schema<LocalModelsStatusResponse>

export interface LocalModelQuickstartRequest {
  readonly packId?: string | undefined
  readonly preferHighQuality?: boolean | undefined
}

export const LocalModelQuickstartRequest = Schema.Struct({
  packId: Schema.optional(Schema.String),
  preferHighQuality: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<LocalModelQuickstartRequest>

export const LocalModelJobKind = Schema.Literals(["quickstart", "pack", "browsed"])
export type LocalModelJobKind = typeof LocalModelJobKind.Type

export const LocalModelJobStage = Schema.Literals([
  "engine",
  "models",
  "ready",
  "paused",
  "completed",
  "failed",
  "cancelled"
])
export type LocalModelJobStage = typeof LocalModelJobStage.Type

export interface LocalModelJobProgressEvent {
  readonly jobId: string
  readonly kind: LocalModelJobKind
  readonly stage: LocalModelJobStage
  readonly percent: number
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly reusedBytes: number
  readonly bytesPerSec: number | null
  readonly etaSec: number | null
  readonly packId: string
  readonly error: string | null
  readonly message?: string | undefined
  readonly updatedAtMs?: number | undefined
}

export const LocalModelJobProgressEvent = Schema.Struct({
  jobId: Schema.String,
  kind: LocalModelJobKind,
  stage: LocalModelJobStage,
  percent: Schema.Number,
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  reusedBytes: Schema.Number,
  bytesPerSec: Schema.NullOr(Schema.Number),
  etaSec: Schema.NullOr(Schema.Number),
  packId: Schema.String,
  error: Schema.NullOr(Schema.String),
  message: Schema.optional(Schema.String),
  updatedAtMs: Schema.optional(Schema.Number)
}) satisfies Schema.Schema<LocalModelJobProgressEvent>

export interface LocalModelJobSnapshot {
  readonly jobId: string
  readonly kind: LocalModelJobKind
  readonly stage: LocalModelJobStage
  readonly percent: number
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly reusedBytes: number
  readonly bytesPerSec: number | null
  readonly etaSec: number | null
  readonly packId: string
  readonly error: string | null
  readonly message?: string | undefined
  readonly startedAtMs: number
  readonly updatedAtMs: number
  readonly finishedAtMs: number | null
  readonly resumable: boolean
}

export const LocalModelJobSnapshot = Schema.Struct({
  jobId: Schema.String,
  kind: LocalModelJobKind,
  stage: LocalModelJobStage,
  percent: Schema.Number,
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  reusedBytes: Schema.Number,
  bytesPerSec: Schema.NullOr(Schema.Number),
  etaSec: Schema.NullOr(Schema.Number),
  packId: Schema.String,
  error: Schema.NullOr(Schema.String),
  message: Schema.optional(Schema.String),
  startedAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
  finishedAtMs: Schema.NullOr(Schema.Number),
  resumable: Schema.Boolean
}) satisfies Schema.Schema<LocalModelJobSnapshot>

export interface LocalModelJobsResponse {
  readonly activeJob: LocalModelJobSnapshot | null
  readonly recentJobs: ReadonlyArray<LocalModelJobSnapshot>
}

export const LocalModelJobsResponse = Schema.Struct({
  activeJob: Schema.NullOr(LocalModelJobSnapshot),
  recentJobs: Schema.Array(LocalModelJobSnapshot)
}) satisfies Schema.Schema<LocalModelJobsResponse>

export interface LocalModelDownloadRequest {
  readonly packId: string
  readonly preferHighQuality?: boolean | undefined
}

export const LocalModelDownloadRequest = Schema.Struct({
  packId: Schema.String,
  preferHighQuality: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<LocalModelDownloadRequest>

export interface LocalModelJobActionRequest {
  readonly jobId?: string | undefined
}

export const LocalModelJobActionRequest = Schema.Struct({
  jobId: Schema.optional(Schema.String)
}) satisfies Schema.Schema<LocalModelJobActionRequest>

export interface LocalModelActivateRequest {
  readonly modelId: string
}

export const LocalModelActivateRequest = Schema.Struct({
  modelId: Schema.String
}) satisfies Schema.Schema<LocalModelActivateRequest>

export interface LocalModelActivateResponse {
  readonly ok: boolean
  readonly activeModelId: string
  readonly loaded: boolean
}

export const LocalModelActivateResponse = Schema.Struct({
  ok: Schema.Boolean,
  activeModelId: Schema.String,
  loaded: Schema.Boolean
}) satisfies Schema.Schema<LocalModelActivateResponse>

export interface LocalModelEjectResponse {
  readonly ok: boolean
  readonly ejectedModelId: string | null
  readonly status: LocalModelsStatusResponse
}

export const LocalModelEjectResponse = Schema.Struct({
  ok: Schema.Boolean,
  ejectedModelId: Schema.NullOr(Schema.String),
  status: LocalModelsStatusResponse
}) satisfies Schema.Schema<LocalModelEjectResponse>

export const LocalModelServerAction = Schema.Literals([
  "start",
  "stop",
  "resolve-contention"
])
export type LocalModelServerAction = typeof LocalModelServerAction.Type

export interface LocalModelServerActionRequest {
  readonly action: LocalModelServerAction
}

export const LocalModelServerActionRequest = Schema.Struct({
  action: LocalModelServerAction
}) satisfies Schema.Schema<LocalModelServerActionRequest>

export const LocalModelSideloadLinkMode = Schema.Literals([
  "hardlink",
  "symlink",
  "copy"
])
export type LocalModelSideloadLinkMode = typeof LocalModelSideloadLinkMode.Type

export interface LocalModelSideloadRequest {
  readonly filePath: string
  readonly displayName?: string | undefined
}

export const LocalModelSideloadRequest = Schema.Struct({
  filePath: Schema.String,
  displayName: Schema.optional(Schema.String)
}) satisfies Schema.Schema<LocalModelSideloadRequest>

export interface LocalModelSideloadResponse {
  readonly ok: boolean
  readonly id: string
  readonly displayName: string
  readonly linkMode: LocalModelSideloadLinkMode
  readonly destPath: string
  readonly companionPaths: ReadonlyArray<string>
  readonly fit: LocalModelPackFit
  readonly totalDeviceGiB: number
  readonly recommendedCtx: number
}

export const LocalModelSideloadResponse = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.String,
  displayName: Schema.String,
  linkMode: LocalModelSideloadLinkMode,
  destPath: Schema.String,
  companionPaths: Schema.Array(Schema.String),
  fit: LocalModelPackFit,
  totalDeviceGiB: Schema.Number,
  recommendedCtx: Schema.Number
}) satisfies Schema.Schema<LocalModelSideloadResponse>

export interface LocalModelSearchEntry {
  readonly repoId: string
  readonly author: string
  readonly modelName: string
  readonly downloads: number
  readonly likes: number
  readonly updatedAt: string | null
  readonly tags: ReadonlyArray<string>
  readonly fit?: LocalModelPackFit | undefined
  readonly estimatedBytes?: number | null | undefined
}

export const LocalModelSearchEntry = Schema.Struct({
  repoId: Schema.String,
  author: Schema.String,
  modelName: Schema.String,
  downloads: Schema.Number,
  likes: Schema.Number,
  updatedAt: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  fit: Schema.optional(LocalModelPackFit),
  estimatedBytes: Schema.optional(Schema.NullOr(Schema.Number))
}) satisfies Schema.Schema<LocalModelSearchEntry>

export interface LocalModelSearchResponse {
  readonly query: string
  readonly results: ReadonlyArray<LocalModelSearchEntry>
}

export const LocalModelSearchResponse = Schema.Struct({
  query: Schema.String,
  results: Schema.Array(LocalModelSearchEntry)
}) satisfies Schema.Schema<LocalModelSearchResponse>

export interface LocalModelSearchFileEntry {
  readonly fileName: string
  readonly sizeBytes: number
  readonly quantization: string | null
  readonly fit: LocalModelPackFit
  readonly totalDeviceGiB: number
  readonly recommendedCtx: number
  readonly isCompanion?: boolean | undefined
}

export const LocalModelSearchFileEntry = Schema.Struct({
  fileName: Schema.String,
  sizeBytes: Schema.Number,
  quantization: Schema.NullOr(Schema.String),
  fit: LocalModelPackFit,
  totalDeviceGiB: Schema.Number,
  recommendedCtx: Schema.Number,
  isCompanion: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<LocalModelSearchFileEntry>

export interface LocalModelSearchFilesResponse {
  readonly repoId: string
  readonly files: ReadonlyArray<LocalModelSearchFileEntry>
}

export const LocalModelSearchFilesResponse = Schema.Struct({
  repoId: Schema.String,
  files: Schema.Array(LocalModelSearchFileEntry)
}) satisfies Schema.Schema<LocalModelSearchFilesResponse>

export interface LocalModelDownloadBrowsedRequest {
  readonly repoId: string
  readonly fileName: string
  readonly displayName?: string | undefined
}

export const LocalModelDownloadBrowsedRequest = Schema.Struct({
  repoId: Schema.String,
  fileName: Schema.String,
  displayName: Schema.optional(Schema.String)
}) satisfies Schema.Schema<LocalModelDownloadBrowsedRequest>

export interface LocalModelDeleteResponse {
  readonly ok: boolean
  readonly id: string
  readonly removedPaths: ReadonlyArray<string>
}

export const LocalModelDeleteResponse = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.String,
  removedPaths: Schema.Array(Schema.String)
}) satisfies Schema.Schema<LocalModelDeleteResponse>

export class LocalModelsControlError extends Schema.TaggedError<LocalModelsControlError>()(
  "LocalModelsControlError",
  {
    code: Schema.String,
    message: Schema.String,
    status: Schema.Number
  }
) {}
